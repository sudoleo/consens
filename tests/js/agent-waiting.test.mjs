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
async function boot({ own = false, knows = 1, pictures = false, remove = async () => json(200, { status: "withdrawn" }), post = async () => json(200, { status: "added" }) } = {}) {
  const calls = [];
  const run = {};
  ctx = loadScripts(["user-settings", "run-mode", "run-registry", "dictated-text", "composer-drafts", "token-budget", "model-picker", "request-deadline", "connect",
    "modal-dialog", "composer-keys", "composer-paste", "agent-activity", "composer-quote", "line-notes", "hold-guard", "agent-chat"].map(name => `static/js/${name}.js`), {
    body: BODY,
    before(w) {
      w.localStorage.setItem("consensio.settingsReset", "2026-10-12");
      w.auth = { currentUser: { uid: "owner", getIdToken: async () => "token" } };
      w.App = { expectedSession: () => ({ verified: true, uid: w.auth.currentUser?.uid }), agentAccess: { uid: "owner", allowed: true }, copyText: vi.fn(), showPopup: vi.fn(), toast: vi.fn(), followup: { renderStoredTurns: vi.fn() }, modelPrefs: [], aiConsent: { ensure: async () => true },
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
        const data = path === "/agent/connect" ? { enabled: true, devices: [{ id: DEVICE, name: "Mac", platform: "macos", online: true, chats: knows, note_images: typeof pictures === "function" ? pictures() : pictures,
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
  function edit(text) {
    button("edit").click();
    const dialog = d.querySelector("dialog.agent-note-editor");
    const input = dialog.querySelector("textarea"), save = dialog.querySelector(".confirm-accept"), cancel = dialog.querySelector(".confirm-cancel");
    if (text) { input.value = text; input.dispatchEvent(new w.Event("input")); save.click(); }
    return { input, save, cancel, dialog };
  }
  return { w, d, calls, field, queue, context, say, button, ended, read, edit, sending, words: () => context.metadata.queue.map(item => item.text), deletes: () => calls.filter(([method]) => method === "DELETE") };
}

it("keeps an explicitly queued message out of live notes, even after an edit, and sends it once at the end", async () => {
  const { w, field, calls, queue, edit, ended } = await boot();
  expect(w.App.agentChat.canQueue()).toBe(false);
  field.value = "Next";
  expect(w.App.agentChat.canQueue()).toBe(true);
  await w.App.agentChat.steer({ afterAnswer: true });
  expect(queue.querySelector(".agent-queue-state").textContent).toBe("Sends after this response");
  edit("Later");
  const [{ queue: [stored] }] = JSON.parse(w.sessionStorage.getItem("agent_pending_runs_owner"));
  expect(stored).toMatchObject({ text: "Later", afterAnswer: true });
  expect(calls).toEqual([]);
  await ended();
  await vi.waitFor(() => expect(w.sendQuestion).toHaveBeenCalledTimes(1));
  expect(field.value).toBe("Later");
});

it("reviews a paste in the waiting editor before saving and never attaches to the main draft", async () => {
  const { w, d, field, say, edit, words, calls } = await boot();
  w.localStorage.setItem("consensio.warnOnPaste", "1");
  await say("Earlier");
  field.value = "Independent draft";
  const { input, save } = edit();
  const marker = "sk-" + "synthetic-only-".repeat(2);
  const files = vi.fn(() => true);
  w.App.attachments = { pasteLongText: files };
  function paste(text) {
    input.focus();
    input.select();
    const event = new w.Event("paste", { bubbles: true, cancelable: true });
    event.clipboardData = { getData: () => text };
    input.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(input.value).toBe("Earlier");
    expect(JSON.stringify([w.sessionStorage, w.localStorage, calls])).not.toContain(marker);
    return d.querySelector('dialog[open][aria-labelledby="pasteTitle"]');
  }
  paste(marker).querySelector('[value="cancel"]').click();
  expect(input.value).toBe("Earlier");
  paste(marker + "\nCorrected").querySelector('[value="remove"]').click();
  expect(input.value).toBe("Corrected");
  expect(field.value).toBe("Independent draft");
  expect(files).not.toHaveBeenCalled();
  save.click();
  await vi.waitFor(() => expect(words()).toEqual(["Corrected"]));
  expect(JSON.stringify([w.sessionStorage, w.localStorage, calls])).not.toContain(marker);
});

describe.each([["at consens", false, CHAT], ["on the user's computer", true, CHAT]])("a waiting message %s", (_, own) => {
  it("is dictated where the microphone wrote it, and no other one is", async () => {
    const { w, field, say, calls, context } = await boot({ own });
    const sent = () => calls.filter(([method]) => method === "POST").map(([, , body]) => [body.text, body.dictated]);
    await say("Typed");
    w.App.dictated.insert(field, "read the male", 0, field.value.length);
    await w.App.agentChat.steer();
    await vi.waitFor(() => expect(sent()).toEqual([["Typed", undefined], ["read the male", true]]));
    expect(context.metadata.queue.at(-1).spoken).toEqual(["read the male"]);
  });

  it.each([["read the mail", true], ["Something else", undefined]])("changed to “%s” is dictated: %s", async (text, dictated) => {
    const { w, field, edit, calls } = await boot({ own });
    w.App.dictated.insert(field, "read the male", 0, field.value.length);
    await w.App.agentChat.steer();
    edit(text);
    await vi.waitFor(() => expect(calls.filter(([method]) => method === "POST")).toHaveLength(2));
    expect(calls.findLast(([method]) => method === "POST")[2]).toMatchObject({ text });
    expect(calls.findLast(([method]) => method === "POST")[2].dictated).toBe(dictated);
  });

  it("pauses unread messages when the server or computer restarts", async () => {
    const { w, queue, say, calls, ended, field } = await boot({ own });
    await say("Already read");
    await say("Wait one");
    await say("Wait two");
    const notes = calls.map(([, , body]) => ({ id: body.note_id, text: body.text }));
    await ended({ status: "failed", agent_failure: { code: own ? "interrupted" : "run_interrupted" },
      agent_activity: [{ kind: "progress", id: `completion:1/note-${notes[0].id}`, from_user: true, text: notes[0].text }],
      ...(own ? { unread_notes: notes.slice(1) } : {}) });
    expect([...queue.querySelectorAll('[data-state="paused"] .agent-queue-text')].map(node => node.textContent)).toEqual(["Wait one", "Wait two"]);
    expect(field.value).toBe("");
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it.each(["stop", "interrupted"])("saves the other paused note during withdrawal on %s", async reason => {
    let finish;
    const { w, say, edit, queue, ended, context, sending } = await boot({ own, remove: () => new Promise(resolve => { finish = resolve; }) });
    await say("Edit this one");
    await say("Keep this one");
    const { cancel } = edit("My correction");
    await vi.waitFor(() => expect(finish).toBeDefined());
    if (reason === "stop") w.App.runRegistry.cancel(context.runId, "user");
    else await ended({ status: "failed", agent_failure: { code: own ? "interrupted" : "run_interrupted" } });
    const saved = () => JSON.parse(w.sessionStorage.getItem("consensio.pausedMessages.v1") || "null")?.chats[0][1].map(item => item.text);
    expect(saved()).toEqual(["Keep this one"]);
    finish(json(200, { status: "withdrawn" }));
    await vi.waitFor(() => expect(cancel.disabled).toBe(false));
    await sending;
    expect(queue.querySelectorAll('[data-state="paused"]')).toHaveLength(1);
    expect(saved()).toEqual(["Keep this one"]);
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it.each([true, false])("does not restore a note another tab has sent, storage event %s", async event => {
    const { w, say, edit, field, calls, ended } = await boot({ own });
    await say("Already sent");
    field.value = "Leave this draft alone";
    const { dialog, cancel } = edit();
    await ended();
    const id = calls[0][2].note_id;
    w.localStorage.setItem(SENT, JSON.stringify([[id, "other-request"]]));
    if (event) {
      w.dispatchEvent(new w.StorageEvent("storage", { key: SENT }));
      expect(dialog.querySelector('[role="status"]').textContent).toContain("can no longer be changed");
    }
    cancel.click();
    expect(field.value).toBe("Leave this draft alone");
    expect(w.sessionStorage.getItem("consensio.composerDrafts.v1")).not.toContain("Already sent");
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it("drops the paused queue only for the deleted bookmark", async () => {
    const { w, say, context, ended } = await boot({ own });
    await say("Private words");
    await ended({ status: "failed", agent_failure: { code: "interrupted" } });
    const saved = () => w.sessionStorage.getItem("consensio.pausedMessages.v1");
    w.App.composerDrafts.drop("other-chat");
    expect(saved()).toContain("Private words");
    w.App.composerDrafts.drop(context.bookmark.id);
    expect(saved()).toBeNull();
  });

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

  it("keeps comments on changed lines with the corrected message", async () => {
    const { w, calls, queue, say, edit, field } = await boot({ own });
    const note = { path: "src/a.js", first: 3, last: 3, before: false, lines: [["+", "x"]], text: "why?" };
    w.App.lineNotes.set([note]);
    await say("Look at @src/a.js");
    expect(calls[0][2].text).toBe("Look at @src/a.js\n\nComments on changed lines:\n\n[1] src/a.js, line 3\n| +x\n↳ why?");
    expect([queue.querySelector(".agent-queue-text").textContent, w.App.lineNotes.has()]).toEqual(["Look at @src/a.js", false]);
    const { input, save } = edit();
    expect(input.value).toBe("Look at @src/a.js");
    input.value = "Check that";
    save.click();
    await vi.waitFor(() => expect(calls.at(-1)[2]?.text).toBe(calls[0][2].text.replace("Look at @src/a.js", "Check that")));
    expect(w.App.lineNotes.list()).toEqual([]);
    expect(field.value).toBe("");
  });

  it("replaces only the saved version, leaving an independent draft and both sets of quotes alone", async () => {
    const { w, calls, say, edit, field, words, deletes, read } = await boot({ own });
    w.App.quote.set([{ text: "Prices", comment: "in euros" }]);
    await say("Also the prices");
    field.value = "New thought";
    w.App.quote.set("Another quote");
    const { dialog, input, save } = edit();
    expect(deletes()).toEqual([]);
    expect(input.value).toBe("Also the prices");
    input.value = "Just 2025";
    save.click();
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(dialog.open).toBe(false);
    expect(calls[2][2].note_id).not.toBe(calls[0][2].note_id);
    expect(calls[2][2].text).toBe(calls[0][2].text.replace("Also the prices", "Just 2025"));
    read(calls[0][2].note_id, "stale");
    expect(words()).toEqual([calls[2][2].text]);
    expect(field.value).toBe("New thought");
    expect(w.App.quote.snapshot()).toBe("Another quote");
  });

  it.each(["Close", "Escape"])("returns an unread edit once on %s and keeps it for reload before closing", async action => {
    const { w, say, calls, edit, words, field, context, ended } = await boot({ own });
    const key = "consensio.composerDrafts.v1";
    const saved = () => JSON.parse(w.sessionStorage.getItem(key)).drafts.find(([id]) => id === context.bookmark.id);
    w.App.quote.set("Waiting quote");
    await say("Waiting words");
    const id = calls[0][2].note_id;
    field.value = "Normal draft";
    w.App.quote.set("Independent quote");
    const { input, cancel, save, dialog } = edit();
    if (action === "Escape") {
      input.value = "Edited";
      input.dispatchEvent(new w.Event("input"));
      expect(dialog.dispatchEvent(new w.Event("cancel", { cancelable: true }))).toBe(false);
    }
    await ended(own ? { unread_notes: [{ id, text: calls[0][2].text }] } : {});
    expect(save.textContent).toBe("Copy");
    expect(words()).toEqual([]);
    expect(JSON.parse(w.localStorage.getItem(SENT))).toContainEqual([id, "withdrawn"]);
    expect([field.value, w.App.quote.snapshot()]).toEqual(["Normal draft", "Independent quote"]);
    expect(saved()[1]).toBe(input.value + "\n\nNormal draft");
    if (action === "Escape") {
      input.value = "Updated after the response";
      input.dispatchEvent(new w.Event("input"));
      expect(saved()[1]).toBe(input.value + "\n\nNormal draft");
      input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    } else cancel.click();
    expect(dialog.isConnected).toBe(false);
    expect(field.value).toBe(input.value + "\n\nNormal draft");
    expect(saved()[1]).toBe(field.value);
    expect(w.App.quote.snapshot().map(quote => quote.text)).toEqual(["Independent quote", "Waiting quote"]);
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it("keeps the correction editable if another device already started the message", async () => {
    let answer;
    const { w, say, button, edit, field, ended, read, calls, words, deletes } = await boot({ own, remove: () => new Promise(resolve => { answer = resolve; }) });
    await say("Also the prices");
    field.value = "New thought";
    w.App.quote.set("Draft quote");
    const { input, save, cancel } = edit("Corrected");
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect([input.readOnly, save.disabled, cancel.disabled]).toEqual([true, true, true]);
    cancel.click();
    save.click();
    expect(deletes()).toHaveLength(1);
    answer(json(409, { code: "note_read" }));
    await vi.waitFor(() => expect(save.textContent).toBe("Copy"));
    expect([button("edit"), button("remove"), button("now")]).toEqual([null, null, null]);
    read(calls[0][2].note_id, "Also the prices");
    expect(words()).toEqual([]);
    await ended();
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect([field.value, w.App.quote.snapshot()]).toEqual(["New thought", "Draft quote"]);
    expect([input.readOnly, input.value]).toEqual([false, "Corrected"]);
    input.value = "My correction";
    save.click();
    expect(w.App.copyText).toHaveBeenCalledWith("My correction", save);
    cancel.click();
    expect([field.value, w.App.quote.snapshot()]).toEqual(["New thought", "Draft quote"]);
    expect(w.sessionStorage.getItem("consensio.composerDrafts.v1") || "").not.toContain("Correction");
  });

  it("never resends a correction when the read event beats the withdrawal response", async () => {
    let answer;
    const { w, say, calls, edit, words, read, ended, field } = await boot({ own, remove: () => new Promise(resolve => { answer = resolve; }) });
    await say("Original");
    field.value = "Draft";
    const { input, save } = edit("Correction");
    await vi.waitFor(() => expect(answer).toBeDefined());
    read(calls[0][2].note_id, "Original");
    answer(json(409, { code: "note_read" }));
    await ended();
    expect(words()).toEqual([]);
    expect([input.value, input.readOnly, save.textContent, field.value]).toEqual(["Correction", false, "Copy", "Draft"]);
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  });

  it("cancels without withdrawing and refuses to save over a version retired in a second tab", async () => {
    const { w, say, calls, edit, words, deletes } = await boot({ own });
    await say("Original");
    edit().cancel.click();
    expect(words()).toEqual(["Original"]);
    const { input, save } = edit();
    w.localStorage.setItem(SENT, JSON.stringify([[calls[0][2].note_id, "withdrawn"]]));
    input.value = "Keep this";
    save.click();
    expect([save.textContent, input.value]).toEqual(["Copy", "Keep this"]);
    expect(deletes()).toEqual([]);
  });

  it("keeps an oversized or failed correction editable without replacing the original", async () => {
    const { w, say, edit, words, deletes } = await boot({ own, remove: async () => json(503, {}) });
    await say("Original");
    w.APP_LIMITS = { consensus_max_question_chars: 8 };
    const { dialog, input, save } = edit("  123456…");
    expect(dialog.querySelector('[role="status"]').textContent).toContain("8 characters");
    expect(deletes()).toEqual([]);
    input.value = "1234567…";
    save.click();
    await vi.waitFor(() => expect(dialog.textContent).toContain("Try again."));
    expect(deletes()).toHaveLength(1);
    expect(words()).toEqual(["Original"]);
    expect([input.value, input.readOnly, save.disabled]).toEqual(["1234567…", false, false]);
  });

  it("waits on when nobody answers, and says so", async () => {
    const { w, say, button, queue, words } = await boot({ own, remove: async () => { throw new TypeError("offline"); } });
    await say("Also the prices");
    button("remove").click();
    await vi.waitFor(() => expect(w.App.toast).toHaveBeenCalledWith({ message: "The message couldn’t be taken back. Try again.", tone: "error" }));
    expect(words()).toEqual(["Also the prices"]);
    expect(queue.querySelector(".agent-queue-item").dataset.state).toBe("waiting");
  });

  it("returns an unread message when the response ends between native Escape and the close event", async () => {
    const { w, say, edit, ended, field } = await boot({ own });
    await say("Waiting");
    const { dialog } = edit();
    dialog.removeAttribute("open");
    await ended();
    dialog.dispatchEvent(new w.Event("close"));
    expect(field.value).toBe("Waiting");
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it("drops the pending return if a late withdrawal response says the note was read", async () => {
    let answer;
    const { w, say, edit, ended, field } = await boot({ own, remove: () => new Promise(resolve => { answer = resolve; }) });
    await say("Waiting");
    field.value = "Normal draft";
    const { save, cancel } = edit("Correction");
    await vi.waitFor(() => expect(answer).toBeDefined());
    await ended();
    answer(json(409, { code: "note_read" }));
    await vi.waitFor(() => expect(save.disabled).toBe(false));
    cancel.click();
    expect(field.value).toBe("Normal draft");
    const stored = JSON.parse(w.sessionStorage.getItem("consensio.composerDrafts.v1"));
    expect(stored.drafts.map(([, text]) => text)).toEqual(["Normal draft"]);
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it("is decided before anything goes out when the response ends meanwhile", async () => {
    let answer;
    const { w, say, edit, ended, field } = await boot({ own, remove: () => new Promise(resolve => { answer = resolve; }) });
    await say("Also the prices");
    const { save, input } = edit("Correction");
    await vi.waitFor(() => expect(answer).toBeDefined());
    await ended();
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect(field.value).toBe("");
    answer(json(200, { status: "withdrawn" }));
    await vi.waitFor(() => expect(save.textContent).toBe("Copy"));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect([field.value, input.value]).toEqual(["", "Correction"]);
    input.closest("dialog").querySelector(".confirm-cancel").click();
    expect(field.value).toBe("Correction");
  });
});

describe("a picture in a running chat", () => {
  async function setup(options = {}) {
    const here = await boot({ own: true, pictures: true, ...options });
    const { w } = here;
    const file = { name: "Screen.png", data: "QUJD", mime: "image/png" };
    const uploads = [];
    w.pendingAttachments = [file];
    w.getAttachmentsPayload = () => w.pendingAttachments.map(item => ({ ...item }));
    w.App.draftFiles = { save: vi.fn(), keepable: () => true, identity: item => item === file ? "original" : "another" };
    w.App.readJson = response => response.json();
    Object.defineProperty(w.crypto, "subtle", { value: {} });
    w.App.connectKey = { sum: async () => "sum", sent: async ({ body }, go) => go(JSON.stringify(body)) };
    const fetch = w.fetch;
    w.fetch = async (url, opts) => {
      if (opts?.method !== "PUT") return fetch(url, opts);
      uploads.push({ url, bytes: [...opts.body] });
      if (options.upload) return options.upload(url);
      const answer = json(200, { file: { id: url.split("/").pop(), status: "ready" } });
      answer.clone = () => answer;
      return answer;
    };
    return { ...here, uploads, file };
  }

  it("keeps an unread picture from another device paused with its attachment after an interruption", async () => {
    const { w, queue, ended } = await boot({ own: true, pictures: true });
    const note = { id: "c".repeat(32), text: "Read this", note_files: [{ id: "remote", name: "Screen.png" }] };
    await ended({ status: "failed", agent_failure: { code: "interrupted" }, unread_notes: [note] });
    expect(queue.querySelector('[data-state="paused"]').textContent).toContain("Paused with files");
    const saved = JSON.parse(w.sessionStorage.getItem("consensio.pausedMessages.v1"));
    expect(saved.chats[0][1][0]).toMatchObject({ text: note.text, files: true });
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it("refreshes a stale device list before sending a picture with text into the same answer", async () => {
    let upgraded = false;
    const { say, calls, uploads, context } = await setup({ pictures: () => upgraded });
    upgraded = true;
    await say("Use this one");
    expect(uploads).toHaveLength(1);
    expect(calls[0][2]).toMatchObject({ image_text: "Use this one", file_ids: [uploads[0].url.split("/").pop()] });
    expect(context.metadata.queue[0].state).toBe("waiting");
  });

  it("binds the uploaded bytes to the note, and the receipt leaves a second identical picture alone", async () => {
    const { w, calls, uploads, file, read, ended, context } = await setup();
    const discarded = vi.fn();
    w.App.composerDrafts = { ...w.App.composerDrafts, discardFiles: discarded };
    await w.App.agentChat.steer();
    expect(uploads).toHaveLength(1);
    expect(uploads[0].bytes).toEqual([65, 66, 67]);
    const id = uploads[0].url.split("/").pop();
    expect(calls).toHaveLength(1);
    const body = calls[0][2];
    expect(body).toEqual({ sign_in: ".", image_text: file.name, note_id: expect.any(String), file_ids: [id], attached: { [id]: { name: file.name, sum: "sum" } } });
    const next = { ...file };
    w.pendingAttachments.push(next);
    expect(w.App.agentChat.waitingAttachments()).toEqual([file]);
    read(body.note_id, file.name);
    read(body.note_id, file.name);
    expect(discarded).toHaveBeenCalledTimes(1);
    const [bookmark, matches] = discarded.mock.calls[0];
    expect(bookmark).toBe(context.bookmark.id);
    expect(matches(file)).toBe(true);
    expect(matches(next)).toBe(false);
    await ended();
    expect(w.sendQuestion).not.toHaveBeenCalled();
  });

  it.each([false, true])("never sends just the words on an older device or a failed upload (supported = %s)", async pictures => {
    const { say, calls, uploads, context } = await setup({ pictures, upload: () => json(503, {}) });
    await say("Check this screenshot");
    expect(uploads).toHaveLength(pictures ? 1 : 0);
    expect(calls).toEqual([]);
    expect(context.metadata.queue[0]).toMatchObject({ state: "queued", files: ["id:original"], text: "Check this screenshot" });
  });

  it("does not deliver to a finished reply when the upload comes back late", async () => {
    let reply;
    const { say, ended, calls, uploads } = await setup({ upload: url => new Promise(resolve => {
      const answer = json(200, { file: { id: url.split("/").pop(), status: "ready" } });
      answer.clone = () => answer;
      reply = () => resolve(answer);
    }) });
    const pending = say("Look");
    await vi.waitFor(() => expect(uploads).toHaveLength(1));
    await ended();
    reply();
    await pending;
    expect(calls).toEqual([]);
  });
});

describe("a message that waits for the end", () => {
  it("sends a photo on its own once and only adds new photos to the next message", async () => {
    const { w, words, calls, ended, field } = await boot();
    const photo = { name: "Screen.png", data: "QUJD", mime: "image/png" };
    w.pendingAttachments = [photo];
    w.getAttachmentsPayload = () => w.pendingAttachments.map(item => ({ ...item }));
    const { agentChat } = w.App;
    expect(agentChat.steering("")).toBeTruthy();
    await agentChat.steer({ now: true });
    expect(words()).toEqual(["Screen.png"]);
    expect(agentChat.waitingAttachments()).toEqual([photo]);
    expect(agentChat.steering("")).toBeNull();
    w.pendingAttachments.push({ ...photo, name: "Second.png" });
    await agentChat.steer();
    expect(words()).toEqual(["Screen.png", "Second.png"]);
    expect(calls).toEqual([]);
    await ended();
    expect(w.sendQuestion).toHaveBeenCalledTimes(1);
    expect(field.value).toBe("Screen.png\n\nSecond.png");
  });

  it.each([true, false])("waits for a photo still being read instead of stopping the answer (it came: %s)", async came => {
    const { w, words, calls } = await boot();
    const photo = { name: "Screen.png", data: "QUJD", mime: "image/png" }, read = Promise.withResolvers();
    let importing = true;
    w.App.attachments = { ...w.App.attachments, isImporting: () => importing };
    w.App.filesRead = () => read.promise;
    w.App.wordsBack = vi.fn();
    expect(w.App.agentChat.steering("")).toBeTruthy();
    const sent = w.App.agentChat.steer();
    expect([words(), calls]).toEqual([[], []]);
    importing = false;
    w.pendingAttachments = came ? [photo] : [];
    w.getAttachmentsPayload = () => w.pendingAttachments.map(item => ({ ...item }));
    read.resolve(came);
    await sent;
    expect([words(), calls]).toEqual([came ? ["Screen.png"] : [], []]);
    // What was written behind the message meanwhile.
    await new Promise(resolve => setTimeout(resolve));
    expect(w.App.wordsBack).toHaveBeenCalledTimes(came ? 1 : 0);
  });

  it("keeps the original attachment references on an edit and waits for the tray before sending", async () => {
    const { w, say, edit, ended, calls, field } = await boot();
    const file = { name: "claim.pdf", data: "QUJD" };
    w.pendingAttachments = [file];
    w.getAttachmentsPayload = () => w.pendingAttachments.map(item => ({ ...item }));
    let ready;
    const restoring = new Promise(resolve => { ready = resolve; });
    w.App.draftFiles = { save: vi.fn(), keepable: () => true, identity: item => item === file ? "original" : "other" };
    await say("Look");
    edit("Check the amount");
    const [{ queue: [stored] }] = JSON.parse(w.sessionStorage.getItem("agent_pending_runs_owner"));
    expect(stored).toMatchObject({ text: "Check the amount", files: true, fileIds: ["original"] });
    expect(calls).toEqual([]);
    // The edit was made before a reload. Only the restored queue has to wait for the tray.
    w.App.draftFiles.restoring = restoring;
    w.pendingAttachments = [];
    await ended();
    expect(w.sendQuestion).not.toHaveBeenCalled();
    expect(field.value).toBe("");
    w.pendingAttachments = [file];
    w.App.draftFiles.restoring = null;
    ready();
    await vi.waitFor(() => expect(w.sendQuestion).toHaveBeenCalledTimes(1));
    expect(field.value).toBe("Check the amount");
  });

  it("leaves without a request when the run never had it", async () => {
    const { say, edit, deletes, field, queue, words } = await boot({ post: async () => json(409, { code: "not_running" }) });
    await say("Afterwards");
    expect(queue.querySelector(".agent-queue-state").textContent).toBe("Sends after this response");
    edit("Later");
    expect(field.value).toBe("");
    expect(words()).toEqual(["Later"]);
    expect(deletes()).toEqual([]);
  });

  it.each([["cut", async () => { throw new TypeError("cut"); }], ["away", async () => json(503, { code: "device_offline" })]])(
    "is asked for at the user's computer when the line broke: %s", async (_, post) => {
      const { say, edit, deletes, field } = await boot({ own: true, post, remove: async () => json(409, { code: "note_read" }) });
      await say("Did it arrive?");
      const { save } = edit("Correction");
      await vi.waitFor(() => expect(save.textContent).toBe("Copy"));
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
    const { say, edit, deletes, field } = await boot({ post: async () => { throw new TypeError("cut"); }, remove: async () => json(409, { code: "note_read" }) });
    await say("Did it arrive?");
    const { save } = edit("Correction");
    await vi.waitFor(() => expect(save.textContent).toBe("Copy"));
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

  it("tells a command that is still being written from one that runs", async () => {
    const { w } = await boot();
    const { waitsFor } = w.App.agentActivity;
    for (const name of ["vm_exec", "vm_install_packages"]) {
      const written = { kind: "status", status: "working", tool: name };
      expect(waitsFor([written])).toBe("Waits until the agent has finished writing the command");
      expect(waitsFor([written, { kind: "tool", id: "one", name, status: "running" }])).toBe("Waits for the running command");
    }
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
    const { w, say, edit, field } = await boot({ remove: () => new Promise(resolve => { answer = resolve; }) });
    await say("Private");
    const { input } = edit("Correction");
    await vi.waitFor(() => expect(answer).toBeDefined());
    w.auth.currentUser = { uid: "other", getIdToken: async () => "other" };
    w.App.runRegistry.clearAll("logout");
    answer(json(200, { status: "withdrawn" }));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(field.value).toBe("");
    expect(input.isConnected).toBe(false);
    expect(w.App.toast).not.toHaveBeenCalled();
  });
});

it("offers nothing where the program on the computer is older", async () => {
  const { say, queue, button } = await boot({ own: true, knows: 0 });
  await say("Also the prices");
  expect(queue.querySelector(".agent-queue-state").textContent).toBe("Read before the next step");
  expect([button("edit"), button("remove")]).toEqual([null, null]);
});
