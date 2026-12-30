/**
 * The composer belongs to a chat (composer-drafts.js).
 *
 * What is typed, quoted and attached for one chat never goes out in another:
 * the field changes with the chat at the click, a message sent while the
 * chosen chat still loads waits for it, and a load that fails brings the
 * field back as it was. The real send paths run; only the network is a stub.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { database } from "./helpers/indexedDb.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

const BODY = `<div class="chat-input-container"><figure id="composerQuote" hidden><blockquote id="composerQuoteText"></blockquote>
    <button id="composerQuoteRemove"></button></figure><div id="attachmentBar" data-max-files="2"></div>
    <button id="attachTrigger"></button><div id="attachMenu"></div><button id="attachUploadOption"></button>
    <input id="attachFileInput" type="file"><textarea id="questionInput"></textarea><button id="sendButton"></button></div>
  <div id="bookmarksContainer"></div><div id="threadHistory"></div><div id="agentQueue" hidden></div>
  <input id="compareOpenAI" type="checkbox" checked><select id="compareOpenAIModel"><option value="gpt-5.4-mini">OpenAI</option></select>
  <input id="compareClaude" type="checkbox" checked><select id="compareClaudeModel"><option value="claude-haiku-4-5">Claude</option></select>
  <div id="agentModelControls"><div class="select-wrapper agent-model-picker"><select id="agentModelDropdown"></select></div>
  <div class="select-wrapper agent-effort-control"><select id="agentReasoningEffort"></select></div><button id="agentModelsRetry" hidden></button></div>
  <section id="agentAnswer" hidden><div id="agentAnswerActivity"></div><div id="agentAnswerBody"></div>
  <p id="agentAnswerError" hidden></p><button id="agentRecover" hidden></button></section>`;

const CATALOG = { token_budget: { remaining: 1, limit: 1, observed_at: 1 }, default_model_id: "plain",
  models: [{ id: "plain", label: "Plain", reasoning_efforts: ["default"], reasoning_available: false }] };
const CHAT = { alpha: "a".repeat(32), beta: "b".repeat(32), gamma: "c".repeat(32), new: "d".repeat(32) };
const basis = name => ({ bookmarkId: name, chatId: CHAT[name], turnId: "e".repeat(32), question: `First in ${name}`,
  consensus: "Answer", executionMode: "agent", currentTurn: { id: "e".repeat(32), question: `First in ${name}`,
    consensus: "Answer", status: "completed", execution_mode: "agent", mode: "Agent" }, historyTurns: [], title: name });
const FILE = { name: "plan.txt", mime: "text/plain", size: 4, data: "cGxhbg==" };

const booted = [];
afterEach(async () => {
  booted.forEach(app => { app.over = true; });
  await new Promise(resolve => setTimeout(resolve, 5));
  booted.splice(0).forEach(app => app.dom.window.close());
});

const STORE = "consensio.composerDrafts.v1";

// stored: what this tab's sessionStorage held before the load.
async function boot({ mode = "agent", scripts = [], stored = null, uid = "owner", maxFiles = 2, before } = {}) {
  const runs = [];
  const uploads = [];
  let app = null;
  app = loadScripts(["static/js/user-settings.js", "static/js/run-mode.js", "static/js/run-registry.js",
    "static/js/dictated-text.js", "static/js/composer-drafts.js", "static/js/token-budget.js", "static/js/model-picker.js", "static/js/request-deadline.js",
    "static/js/agent-activity.js", "static/js/composer-quote.js", "static/js/attachments.js", "static/js/image-markup.js", "static/js/file-kinds.js", "static/js/agent-workspace.js",
    ...scripts, "static/js/hold-guard.js", "static/js/agent-chat.js", "static/js/run-view.js", "static/js/query-send.js"], {
    body: BODY.replace('data-max-files="2"', `data-max-files="${maxFiles}"`),
    before(window) {
      window.isUserPlus = true;
      if (stored) window.sessionStorage.setItem(STORE, stored);
      window.auth = { currentUser: { uid, emailVerified: true, getIdToken: async () => "token" } };
      window.App = {
        expectedSession: () => ({ account: true, verified: true, uid: window.auth.currentUser?.uid || null }),
        agentAccess: { uid, allowed: true }, showPopup: vi.fn(), toast: vi.fn(), state: { set() {} },
        followup: { renderStoredTurns() {}, syncThread() {}, reset() {}, clearHistory() {} },
        getSelectedModelCount: () => 2,
        modelPrefs: [
          { key: "OpenAI", provider: "openai", endpoint: "/ask_openai", responseId: "o", checkId: "compareOpenAI", selectId: "compareOpenAIModel" },
          { key: "Claude", provider: "anthropic", endpoint: "/ask_claude", responseId: "c", checkId: "compareClaude", selectId: "compareClaudeModel" }],
        getModelOptionLabel: option => option?.textContent || "",
      };
      window.injectMarkdown = (el, markdown) => { el.textContent = markdown; };
      window.fetch = vi.fn(async (url, options) => {
        // A list asked for late finds its page gone (agent-workspace.js schedule).
        if (app?.over) return new Promise(() => {});
        if (String(url).endsWith("/files") && options?.method === "POST") {
          return new Promise(resolve => uploads.push({ url, name: JSON.parse(options.body).name,
            store: () => resolve({ ok: true, json: async () => ({ file: { id: "f".repeat(32), name: JSON.parse(options.body).name, warnings: [] } }) }),
            refuse: () => resolve({ ok: false, status: 400, json: async () => ({ detail: "Page limit: 80 pages." }) }) }));
        }
        return { ok: true, json: async () => String(url).startsWith("/agent/models") ? structuredClone(CATALOG)
          : url === "/chats" ? { chat: { id: CHAT.new } } : url === "/prepare" ? { system_prompt: "" } : { files: [] } };
      });
      window.streamSSERequest = vi.fn((url, body, _signal, handlers, options) => new Promise(resolve => runs.push({ url, body, handlers, options, resolve })));
      window.acceptPersistedConsensusBookmark = vi.fn();
      window.saveBookmark = vi.fn(async () => ({}));
      before?.(window);
    },
  });
  booted.push(app);
  const { window, document } = app;
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  window.App.runMode.set(mode === "agent" ? "compare" : "agent");
  window.App.runMode.set(mode);
  if (mode === "agent") await vi.waitFor(() => expect(document.getElementById("agentModelDropdown").disabled).toBe(false));
  const registry = window.App.runRegistry;
  const input = document.getElementById("questionInput");
  return { ...app, registry, input, runs, uploads,
    type(text) { input.value = text; input.dispatchEvent(new window.Event("input", { bubbles: true })); },
    show: name => registry.showSavedView({ type: "bookmark", bookmarkId: name }, basis(name)),
    attach(file = FILE) { window.pendingAttachments.push({ ...file }); window.renderAttachmentChips(); },
    files: () => window.pendingAttachments.map(file => file.name),
    readyFiles: () => window.getAttachmentsPayload().map(file => file.name),
    // What a reload finds: the page's last word is written as it goes.
    leave() { window.dispatchEvent(new window.Event("pagehide")); return window.sessionStorage.getItem(STORE); },
    drafts: () => Object.fromEntries(JSON.parse(window.sessionStorage.getItem(STORE) || "null")?.drafts || []),
    settle: () => new Promise(resolve => setTimeout(resolve, 20)),
  };
}

it("keeps an unsent question and its bytes in the original while branching from an earlier answer", async () => {
  const app = await boot({ scripts: ["static/js/answer-copy.js", "static/js/chat-branch.js"] });
  const { window, input, registry } = app;
  const earlier = "1".repeat(32);
  registry.showSavedView({ type: "bookmark", bookmarkId: "alpha" },
    { ...basis("alpha"), historyTurns: [{ ...basis("alpha").currentTurn, id: earlier }] });
  app.type("Use this plan?");
  app.attach();
  window.openBookmark = vi.fn();
  const added = vi.fn();
  window.App.bookmarkUi = { added };
  const fetch = window.fetch;
  let finish;
  window.fetch = vi.fn((url, options) => url.endsWith("/branch") ? new Promise(resolve => {
    finish = () => resolve({ ok: true, json: async () => ({ bookmark_meta: { id: "gamma", chat_id: CHAT.gamma } }) });
  }) : fetch(url, options));
  const copy = window.App.chatBranch.start({ chatId: CHAT.alpha, turnId: earlier });
  await vi.waitFor(() => expect(finish).toBeDefined());
  const [, request] = window.fetch.mock.calls.find(([url]) => url.endsWith("/branch"));
  expect(JSON.parse(request.body)).toEqual({ bookmark_id: "alpha", turn_id: earlier });
  app.show("beta");
  app.type("A different question");
  finish();
  expect(await copy).toBe(false);
  expect(added).toHaveBeenCalledOnce();
  expect(window.openBookmark).not.toHaveBeenCalled();
  expect(input.value).toBe("A different question");
  app.show("gamma");
  expect(input.value).toBe("");
  expect(app.files()).toEqual([]);
  app.show("alpha");
  expect(input.value).toBe("Use this plan?");
  expect(window.pendingAttachments).toMatchObject([FILE]);
  expect(app.uploads).toEqual([]);
  expect(app.runs).toEqual([]);
});

it("puts an earlier question under the draft that waits in New chat", async () => {
  const app = await boot({ scripts: ["static/js/answer-copy.js", "static/js/chat-branch.js"] });
  const { window, document, input, registry } = app;
  const button = document.createElement("button");
  button.id = "newRunButton";
  button.addEventListener("click", () => registry.clearVisible());
  document.body.append(button);
  window.App.followup.before = async () => null;
  app.type("A draft of its own");
  window.App.quote.set("Words from elsewhere");
  app.attach();
  app.show("alpha");
  expect(input.value).toBe("");
  document.getElementById("threadHistory").innerHTML = `<article class="thread-history-turn" data-turn-id="t1">
    <div class="thread-ask-bubble"><p data-question="First in alpha"></p></div></article>`;
  await window.App.chatBranch.edit(document.querySelector("#threadHistory .thread-ask-bubble"));
  expect(input.value).toContain("A draft of its own");
  expect(input.value).toContain("First in alpha");
  expect(app.files()).toEqual(["plan.txt"]);
  expect(window.App.quote.text()).toBe("Words from elsewhere");
});

describe("two sends in the same moment", () => {
  // The clock stands: everything here falls into the window of a double click.
  async function still(options) {
    const app = await boot(options);
    const now = app.window.Date.now();
    app.window.Date.now = () => now;
    const asked = () => app.runs.map(run => [run.body.chat_id, run.body.question]);
    const send = async () => { app.window.sendQuestion(); await app.settle(); };
    return { ...app, asked, send };
  }

  it("send two different messages, in two chats or one after the other in the same", async () => {
    const app = await still();
    app.show("alpha");
    app.type("For alpha");
    await app.send();
    app.show("beta");
    app.type("For beta");
    await app.send();
    expect(app.asked()).toEqual([[CHAT.alpha, "For alpha"], [CHAT.beta, "For beta"]]);

    app.runs[1].resolve({ ok: false, status: 400, data: { detail: "No." } });
    await app.settle();
    app.type("Second");
    await app.send();
    expect(app.asked().slice(2)).toEqual([[CHAT.beta, "Second"]]);
    expect(app.input.value).toBe("");
  });

  it("send files without words when they are not the same files", async () => {
    const app = await still();
    app.show("alpha");
    app.attach();
    await app.send();
    app.show("beta");
    app.attach({ ...FILE, name: "other.txt" });
    await app.send();
    expect(app.registry.list().map(run => run.attachmentMeta.map(file => file.name))).toEqual([["plan.txt"], ["other.txt"]]);
  });

  it("keeps the comparison preview local while only file metadata goes to the bookmark", async () => {
    const app = await still({ mode: "compare" });
    app.type("Compare");
    const picture = { name: "photo.png", mime: "image/png", size: 3 };
    app.attach({ ...picture, data: "YWJj" });
    await app.send();
    const [context] = app.registry.list();
    expect(context.attachmentMeta).toEqual([picture]);
    const row = app.document.createElement("div");
    app.window.App.attachments.renderMessageAttachments(row, context.attachmentMeta);
    expect(row.querySelector("img").src).toBe("data:image/png;base64,YWJj");
  });

  it("ties the upload and picture to the actual run when another chat sends the same filename", async () => {
    const app = await still();
    const { attachments } = app.window.App;
    const row = app.document.body.appendChild(app.document.createElement("div"));
    row.className = "message-attachments";
    for (const [chat, data] of [["alpha", "YWJj"], ["beta", "ZGVm"]]) {
      app.show(chat);
      app.type("Picture in " + chat);
      app.attach({ name: "pic.png", mime: "image/png", data, size: 3 });
      await app.send();
    }
    await vi.waitFor(() => expect(app.uploads).toHaveLength(2));
    const [alpha, beta] = app.registry.list();
    attachments.renderMessageAttachments(row, [...alpha.attachmentMeta, ...beta.attachmentMeta]);
    expect([...row.querySelectorAll("img")].map(image => image.src)).toEqual(["data:image/png;base64,YWJj", "data:image/png;base64,ZGVm"]);
    expect(row.querySelectorAll(".is-uploading")).toHaveLength(2);
    app.uploads[1].store();
    await vi.waitFor(() => expect(row.querySelectorAll(".is-uploading")).toHaveLength(1));
    expect(row.querySelector(".is-uploading img").src).toBe("data:image/png;base64,YWJj");
    app.uploads[0].store();
    await vi.waitFor(() => expect(row.querySelector(".is-uploading")).toBeNull());
  });

  it("never stop the answer the words just went to", async () => {
    const app = await still();
    app.show("alpha");
    app.type("First");
    await app.send();
    const { Date: clock } = app.window;
    const later = clock.now() + 60_000;
    clock.now = () => later;
    app.type("And the other table?");
    app.window.sendQuestion();
    app.window.sendQuestion();
    await app.settle();
    expect(app.input.value).toBe("");
    expect(app.registry.visible().status).toBe("running");
    // A click of its own does.
    clock.now = () => later + 1000;
    await app.send();
    expect(app.registry.list()[0].status).toBe("canceled");
  });

  it.each(["agent", "compare"])("send the same message once (%s)", async mode => {
    const app = await still({ mode });
    if (mode === "agent") app.show("alpha");
    app.type("Once");
    app.window.sendQuestion();
    app.window.sendQuestion();
    await app.settle();
    expect(app.registry.list()).toHaveLength(1);

    // Refused at once, its words are back in the field under the second click.
    const sent = app.runs.length;
    app.runs.forEach(run => run.resolve({ ok: false, status: 400, data: { detail: "No." } }));
    await app.settle();
    expect(app.window.isRunActive()).toBe(false);
    app.type("Once");
    await app.send();
    app.type("");
    await app.send();
    expect(app.runs).toHaveLength(sent);
    expect(app.registry.list()).toHaveLength(1);
  });

  it("let a waiting message go out by itself, also with the same words", async () => {
    const app = await still();
    app.show("alpha");
    app.type("Go on");
    await app.send();
    app.runs[0].resolve({ ok: false, status: 400, data: { detail: "No." } });
    await app.settle();
    app.type("Go on");
    app.window.sendQuestion({ unasked: true });
    await app.settle();
    expect(app.asked()).toEqual([[CHAT.alpha, "Go on"], [CHAT.alpha, "Go on"]]);
  });
});

describe("attachments of paused messages", () => {
  const saved = "consensio.pausedMessages.v1";
  const other = { ...FILE, name: "other.txt", data: "bmV3" };
  async function tab(db, storage = {}, sentNote = null, receipt = "another-request") {
    const app = await boot({ scripts: ["static/js/device-store.js", "static/js/draft-files.js"], before(w) {
      Object.defineProperty(w, "indexedDB", { value: db });
      for (const [key, value] of Object.entries(storage)) w.sessionStorage.setItem(key, value);
      if (sentNote) w.localStorage.setItem("consensio.sentNotes.v1", JSON.stringify([[sentNote, receipt]]));
    } });
    app.show("alpha");
    await app.window.App.draftFiles.restoring;
    app.window.App.agentChat.syncComposer();
    return app;
  }
  async function stopWithFile(db = database(), second = false) {
    const app = await tab(db);
    app.type("First");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.runs[0].options.onResponse(new Response());
    app.attach();
    app.type("Check this claim");
    await app.window.sendQuestion();
    if (second) {
      app.attach(other);
      app.type("Check the second one");
      await app.window.sendQuestion();
    }
    app.registry.cancel(app.registry.visible().runId, "user");
    app.window.App.agentChat.syncComposer();
    return app;
  }
  const answer = (run, chat = CHAT.alpha, bookmark = "alpha") => run.resolve({ ok: true, data: { response: "Done", chat_id: chat, turn_id: "1".repeat(32),
    turn: { id: "1".repeat(32), question: run.body.question, consensus: "Done", mode: "Agent", execution_mode: "agent" },
    bookmark_meta: { id: bookmark } } });
  const resume = app => app.document.querySelector('#agentQueue [data-state="paused"] .agent-queue-now').click();

  const shot = { name: "shot.png", mime: "image/png", size: 3, data: "YWJj" };
  const marked = text => ({ ...shot, data: "ZGVm", markup: { original: shot, marks: [{ x: 2, y: 1, text }] } });
  function preview(app, index = 0) {
    const open = vi.fn();
    app.window.App.attachmentViewer = { open };
    app.document.querySelectorAll("#attachmentBar .attachment-chip-preview")[index].click();
    return app.window.App.imageMarkup.editor(open.mock.calls[0][0]);
  }

  it.each(["away", "editor"])("keeps the queued picture with its passage when the answer fails (%s)", async mode => {
    const app = await boot({ scripts: ["static/js/modal-dialog.js", "static/js/device-store.js", "static/js/draft-files.js"],
      before(w) { Object.defineProperty(w, "indexedDB", { value: database() }); } });
    const { window, document } = app;
    const { quote } = window.App;
    app.show("alpha");
    app.type("First");
    window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.runs[0].options.onResponse(new Response());
    quote.set([{ text: "The station", comment: "", link: "station" }]);
    app.attach({ ...shot, passage: "station" });
    app.type("Which?");
    await window.sendQuestion();
    if (mode === "away") {
      app.show("beta");
      app.attach(shot);
    } else {
      document.querySelector("#agentQueue .agent-queue-edit").click();
      document.querySelector(".agent-note-editor textarea").value = "When?";
    }
    app.runs[0].resolve({ ok: false, status: 400, data: { detail: "No." } });
    if (mode === "away") {
      await vi.waitFor(() => expect(window.App.toast).toHaveBeenCalled());
      expect(window.pendingAttachments).toEqual([shot]);
      app.show("alpha");
    } else {
      await vi.waitFor(() => expect(document.querySelector(".agent-note-editor .confirm-cancel").textContent).toBe("Close"));
      document.querySelector(".agent-note-editor .confirm-cancel").click();
      await vi.waitFor(() => expect(app.input.value).toBe("When?"));
    }
    expect(app.files()).toEqual([shot.name]);
    expect(quote.compose(app.input.value)).toContain("The station\n📎 Image 1");
  });

  it("counts paused files against their own messages only", async () => {
    const app = await boot({ maxFiles: 5, scripts: ["static/js/device-store.js", "static/js/draft-files.js"],
      before(w) { Object.defineProperty(w, "indexedDB", { value: database() }); } });
    app.show("alpha");
    app.type("First");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.runs[0].options.onResponse(new Response());
    for (let n = 0; n < 2; n++) {
      for (let i = 0; i < 5; i++) app.attach(shot);
      app.type("Pictures " + n);
      await app.window.App.agentChat.steer({ afterAnswer: true });
    }
    app.registry.cancel(app.registry.visible().runId, "user");
    app.window.App.agentChat.syncComposer();
    expect(app.document.querySelectorAll('#agentQueue [data-state="paused"]')).toHaveLength(2);
    expect(app.window.App.attachments.freeSlots()).toBe(5);
    app.attach(shot);
    expect(app.window.App.attachments.freeSlots()).toBe(4);
    expect(app.document.getElementById("attachmentLimitNotice")).toBeNull();
  });

  it("ignores stale screenshot edits and removals when the chat changes or the same tray moves", async () => {
    const app = await tab(database());
    app.attach(shot);
    const edit = preview(app);
    const remove = app.document.querySelector("#attachmentBar .attachment-chip-remove");
    app.show("beta");
    app.attach(shot);
    remove.click();
    expect(edit(marked("late"))).toBe(false);
    expect(app.window.pendingAttachments).toEqual([shot]);
    const editBeta = preview(app);
    const message = app.window.App.composerDrafts.lift();
    app.show("alpha");
    app.window.App.composerDrafts.land(message);
    expect(editBeta(marked("moved"))).toBe(false);
    expect(app.window.pendingAttachments).toEqual([shot, shot]);
    expect(preview(app, 1)(marked("alpha"))).toBe(true);
    expect(app.window.pendingAttachments).toEqual([shot, marked("alpha")]);
  });

  it("keeps a marked screenshot with its queue entry and its identical twin editable across reload and receipt", async () => {
    const db = database();
    const app = await tab(db);
    app.type("First");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.attach(shot);
    const edit = preview(app);
    expect(edit(marked("queued"))).toBe(true);
    app.type("Read this");
    await app.window.sendQuestion();
    expect(edit(marked("late"))).toBe(false);
    expect(preview(app)).toBeUndefined();
    app.registry.cancel(app.registry.visible().runId, "user");
    app.window.App.agentChat.syncComposer();
    expect(preview(app)).toBeUndefined();
    app.attach(shot);
    expect(preview(app, 1)(marked("draft"))).toBe(true);
    await vi.waitFor(() => expect([...db.records.values()][0]?.[0][1].map(f => f.markup)).toEqual(
      [marked("queued").markup, marked("draft").markup]));
    const paused = app.window.sessionStorage.getItem(saved);
    const note = JSON.parse(paused).chats[0][1][0];
    const storage = { [saved]: paused, "consensio.draftFiles.v1": app.window.sessionStorage.getItem("consensio.draftFiles.v1") };
    const again = await tab(db, storage);
    expect(preview(again)).toBeUndefined();
    const change = preview(again, 1);
    const key = "consensio.sentNotes.v1";
    again.window.localStorage.setItem(key, JSON.stringify([[note.noteId, "another-request"]]));
    again.window.dispatchEvent(new again.window.StorageEvent("storage", { key }));
    expect(again.window.pendingAttachments).toEqual([marked("draft")]);
    expect(change(marked("kept"))).toBe(true);
    expect(again.window.pendingAttachments).toEqual([marked("kept")]);
    expect(again.window.getAttachmentsPayload()).toEqual([{ ...shot, data: "ZGVm" }]);
  });

  it("a rejected upload returns the editable screenshot only to the chat that sent it", async () => {
    const app = await tab(database());
    app.attach(marked("alpha"));
    app.type("Look");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const uploading = app.registry.visible();
    expect(uploading.attachments).toEqual([{ ...shot, data: "ZGVm" }]);
    app.show("beta");
    app.attach(marked("beta"));
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(uploading.controllers.query).toBeNull());
    expect(app.window.pendingAttachments).toEqual([marked("beta")]);
    app.show("alpha");
    expect(app.window.pendingAttachments[0]).toMatchObject({ ...marked("alpha"), error: "Page limit: 80 pages." });
    expect(preview(app)(shot)).toBe(true);
    expect(app.window.pendingAttachments).toEqual([shot]);
  });

  it("only shows upload errors from the latest attempt on editable pictures", async () => {
    const app = await tab(database());
    app.attach(marked("first"));
    app.type("Look");
    const first = app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.uploads[0].refuse();
    await first;
    expect(app.window.pendingAttachments).toEqual([{ ...marked("first"), error: "Page limit: 80 pages." }]);
    app.attach(other);
    const second = app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(2));
    app.uploads[1].store();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(3));
    app.uploads[2].refuse();
    await second;
    expect(app.window.pendingAttachments).toEqual([marked("first"), { ...other, error: "Page limit: 80 pages." }]);
  });

  it("a delayed outbox write cannot remove a later edit with identical bytes", async () => {
    const app = await tab(database());
    const saved = Promise.withResolvers();
    const put = vi.fn(() => saved.promise);
    app.window.App.connectOutbox = { takes: () => true, put, waiting: () => [] };
    app.attach(marked("sent"));
    app.type("Look");
    const sending = app.window.sendQuestion();
    await vi.waitFor(() => expect(put).toHaveBeenCalledOnce());
    expect(put.mock.calls[0][1].files).toEqual([{ ...shot, data: "ZGVm" }]);
    expect(preview(app)(marked("later"))).toBe(true);
    saved.resolve(true);
    await sending;
    expect(app.input.value).toBe("");
    expect(app.window.pendingAttachments).toEqual([marked("later")]);
  });

  it("keeps the paused file behind when the current draft starts another chat", async () => {
    const app = await stopWithFile();
    app.type("Unrelated");
    app.attach(other);
    const button = app.document.createElement("button");
    button.id = "newRunButton";
    button.onclick = () => app.registry.clearVisible();
    app.document.body.append(button);
    app.window.App.agentChat.anotherChat();
    expect(app.input.value).toBe("Unrelated");
    expect(app.files()).toEqual(["other.txt"]);
    app.show("alpha");
    expect(app.files()).toEqual(["plan.txt"]);
  });

  it("removing a paused message never lends its attachment to a different draft", async () => {
    const app = await stopWithFile();
    app.attach(other);
    app.document.querySelector("#agentQueue .agent-queue-remove").click();
    expect(app.files()).toEqual(["other.txt"]);
    app.type("Unrelated");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["other.txt"]));
  });

  it.each(["receipt", "withdrawn", "upload"])("reload keeps only the correct paused attachments after %s", async phase => {
    const db = database();
    const first = await stopWithFile(db);
    first.attach(other);
    await vi.waitFor(() => expect([...db.records.values()][0]?.[0][1]).toHaveLength(2));
    if (phase === "upload") {
      resume(first);
      await vi.waitFor(() => expect(first.uploads).toHaveLength(1));
      await first.settle();
    }
    const paused = first.window.sessionStorage.getItem(saved);
    const note = JSON.parse(paused).chats[0][1][0].noteId;
    const app = await tab(db, { [saved]: paused,
      "consensio.draftFiles.v1": first.window.sessionStorage.getItem("consensio.draftFiles.v1") }, phase === "upload" ? null : note, phase === "withdrawn" ? "withdrawn" : "another-request");
    if (phase !== "upload") {
      expect(app.files()).toEqual(["other.txt"]);
      expect(app.document.querySelector('#agentQueue [data-state="paused"]')).toBeNull();
      app.type("Unrelated");
      app.window.sendQuestion();
      await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["other.txt"]));
    } else {
      expect(app.files().sort()).toEqual(["other.txt", "plan.txt"]);
      resume(app);
      await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["plan.txt"]));
    }
  });

  it.each(["refuse", "stop", "reload"])("never returns a file delivered by a second tab during upload (%s)", async outcome => {
    const db = database();
    const app = await stopWithFile(db);
    const key = "consensio.sentNotes.v1";
    const note = JSON.parse(app.window.sessionStorage.getItem(saved)).chats[0][1][0].noteId;
    resume(app);
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const upload = app.registry.visible();
    app.attach(other);
    app.window.localStorage.setItem(key, JSON.stringify([[note, "another-request"]]));
    app.window.dispatchEvent(new app.window.StorageEvent("storage", { key }));
    if (outcome === "reload") {
      await vi.waitFor(() => expect([...db.records.values()][0]?.[0][1].map(file => file.name)).toEqual(["other.txt"]));
      const next = await tab(db, { "consensio.draftFiles.v1": app.window.sessionStorage.getItem("consensio.draftFiles.v1") }, note);
      expect(next.files()).toEqual(["other.txt"]);
      return;
    }
    if (outcome === "stop") app.registry.cancel(upload.runId, "user");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(upload.controllers.query).toBeNull());
    expect(app.files()).toEqual(["other.txt"]);
    expect(app.document.querySelector('#agentQueue [data-state="paused"]')).toBeNull();
  });

  async function connectTab() {
    const device = { id: "mac", name: "Mac", online: true, providers: {
      claude: { state: "ready", models: [{ id: "m1", label: "M1", efforts: [], default: true }], usage: [] } } };
    const app = await boot({ scripts: ["static/js/connect.js"], before(w) {
      w.App.createModelMark = () => w.document.createElement("i");
      w.App.aiConsent = { ensure: async () => true };
      const fetch = w.fetch;
      w.fetch = async (url, options) => {
        if (url === "/agent/connect") return Response.json({ enabled: true, devices: [device] });
        if (options?.method === "PUT" && url.includes("/files/")) {
          const id = url.split("/").at(-1);
          return new Promise(resolve => app.uploads.push({ id, store: () => resolve(Response.json({ file: { id, name: FILE.name, warnings: [] } })) }));
        }
        return fetch(url, options);
      };
    } });
    const { App } = app.window;
    App.connect.setAccess("owner", { claude: true });
    await vi.waitFor(() => expect(App.connect.status()).toBe("ready"));
    App.agentChat.choosePlan({ model_id: "plan:claude:m1", device_id: device.id });
    const id = `pc_mac_${CHAT.alpha}`;
    app.registry.showSavedView({ type: "bookmark", bookmarkId: id }, { ...basis("alpha"), chatId: id, bookmarkId: id });
    return app;
  }

  const races = ["paused", "automatic"].flatMap(mode => ["receipt", "conflict"].flatMap(when =>
    ["consens", "connect"].map(target => [mode, when, target])));
  it.each(races)(
    "keeps the %s follow-up out of the composer after a second tab sends it during upload (%s, %s)", async (mode, when, target) => {
      const own = target === "connect";
      const app = own ? await connectTab() : await tab(database());
      const chat = own ? `pc_mac_${CHAT.alpha}` : CHAT.alpha;
      const bookmark = own ? chat : "alpha";
      app.type("First");
      app.window.sendQuestion();
      await vi.waitFor(() => expect(app.runs).toHaveLength(1));
      app.runs[0].options.onResponse(new Response());
      app.attach();
      app.type("Check this claim");
      await app.window.sendQuestion();
      if (mode === "paused") {
        app.registry.cancel(app.registry.visible().runId, "user");
        app.window.App.agentChat.syncComposer();
        resume(app);
      } else answer(app.runs[0], chat, bookmark);
      await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
      const run = app.registry.visible();
      expect(run.metadata.chatId).toBe(chat);
      const [note] = run.metadata.sends;
      const request = run.requestIdentity;
      const key = "consensio.sentNotes.v1";
      const refresh = vi.fn();
      app.window.App.bookmarkUi = { refresh };
      if (when === "receipt") {
        app.window.localStorage.setItem(key, JSON.stringify([[note, run.requestIdentity]]));
        app.window.dispatchEvent(new app.window.StorageEvent("storage", { key }));
      }
      app.uploads[0].store();
      if (when === "conflict") {
        await vi.waitFor(() => expect(app.runs).toHaveLength(2));
        const { body, resolve } = app.runs[1];
        expect(body.file_ids).toEqual([own ? app.uploads[0].id : "f".repeat(32)]);
        const response = Response.json({ error: "Request identity conflicts with different files", code: "request_conflict", recoverable: false }, { status: 409 });
        const reply = own ? app.window.App.connect.stream("/agent", body).response(response) : response;
        app.runs[1].options.onResponse(reply);
        resolve({ ok: reply.ok, streamed: false, status: reply.status, data: await reply.json() });
      }
      await vi.waitFor(() => expect(app.runs.length > 1 || !run.controllers.query).toBe(true));
      expect(app.runs).toHaveLength(when === "receipt" ? 1 : 2);
      await vi.waitFor(() => expect(run.controllers.query).toBeNull());
      expect(app.input.value).toBe("");
      expect(app.files()).toEqual([]);
      expect(new Map(JSON.parse(app.window.localStorage.getItem(key))).get(note)).toBe(request);
      expect(app.document.querySelector('#agentQueue [data-state="paused"]')).toBeNull();
      expect(refresh).toHaveBeenCalledWith(bookmark);
      expect(run.requestIdentity).not.toBe(request);
      expect(app.window.sessionStorage.getItem("agent_pending_runs_owner") || "").not.toContain(request);
      app.window.sendQuestion();
      await app.settle();
      expect(app.uploads).toHaveLength(1);
      expect(app.runs).toHaveLength(when === "receipt" ? 1 : 2);
    });

  it("does not give other tabs a receipt for a refused upload-backed message", async () => {
    const app = await stopWithFile();
    resume(app);
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.uploads[0].store();
    await vi.waitFor(() => expect(app.runs).toHaveLength(2));
    const { options, resolve } = app.runs[1];
    const [note] = app.registry.visible().metadata.sends;
    options.onResponse(new Response(null, { status: 400 }));
    resolve({ ok: false, streamed: false, status: 400, data: { error: "Refused" } });
    await vi.waitFor(() => expect(app.input.value).toBe("Check this claim"));
    expect(app.files()).toEqual(["plan.txt"]);
    expect(app.window.localStorage.getItem("consensio.sentNotes.v1") || "").not.toContain(note);
  });

  it.each([
    ["upload", other], ["post", other], ["refusal", other],
    ["upload", marked("second")], ["post", marked("second")], ["refusal", marked("second")],
  ])("returns only the unsent part when another tab sends the first file during %s (case %#)", async (phase, remaining) => {
    const app = await tab(database());
    app.type("First");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.attach();
    app.type("Check this claim");
    await app.window.sendQuestion();
    app.attach(remaining);
    app.type("Check the second one");
    await app.window.sendQuestion();
    answer(app.runs[0]);
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const run = app.registry.visible();
    expect(run.metadata.sends).toHaveLength(2);
    const receipt = () => app.window.localStorage.setItem("consensio.sentNotes.v1", JSON.stringify([[run.metadata.sends[0], "other-request"]]));
    if (phase !== "post") receipt();
    app.uploads[0].store();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(2));
    if (phase === "refusal") app.uploads[1].refuse();
    else app.uploads[1].store();
    if (phase === "post") {
      await vi.waitFor(() => expect(app.runs).toHaveLength(2));
      receipt();
      app.runs[1].resolve({ ok: false, status: 409, streamed: false, data: { error: "Busy", code: "busy", recoverable: false } });
    }
    await vi.waitFor(() => expect(run.controllers.query).toBeNull());
    expect(app.runs).toHaveLength(phase === "post" ? 2 : 1);
    expect(app.input.value).toBe("Check the second one");
    expect(app.window.pendingAttachments).toEqual([phase === "refusal" ? { ...remaining, error: "Page limit: 80 pages." } : remaining]);
  });

  it.each(["refuse", "stop"])("keeps a paused upload retryable after %s", async outcome => {
    const app = await stopWithFile();
    resume(app);
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const upload = app.registry.visible();
    if (outcome === "stop") app.registry.cancel(app.registry.visible().runId, "user");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(upload.controllers.query).toBeNull());
    await vi.waitFor(() => expect(app.files()).toEqual(["plan.txt"]));
    app.window.App.agentChat.syncComposer();
    resume(app);
    await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["plan.txt", "plan.txt"]));
    app.uploads[1].store();
    await vi.waitFor(() => expect(app.runs[1]?.body.question).toBe("Check this claim"));
  });

  it("keeps reserved files with the original chat across a handoff", async () => {
    const app = await stopWithFile();
    app.type("Unrelated");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(2));
    app.attach(other);
    app.registry.move(app.registry.visible().runId, basis("beta"));
    expect(app.files()).toEqual(["other.txt"]);
    app.show("alpha");
    expect(app.files()).toEqual(["plan.txt"]);
  });

  it.each(["owner", "other", "upload"])("only the returning writer can resume after expiry (%s)", async phase => {
    const uid = phase === "upload" ? "owner" : phase;
    const app = await stopWithFile();
    const state = id => {
      app.window.auth.currentUser = id ? { uid: id, getIdToken: async () => "token" } : null;
      app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: id } }));
    };
    state("owner");
    if (phase === "upload") {
      resume(app);
      await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    }
    app.window.auth.currentUser = null;
    app.window.App.composerDrafts.setAside();
    app.registry.clearAll("logout");
    state(null);
    expect(app.window.sessionStorage.getItem(saved)).toBeNull();
    state(uid);
    await vi.waitFor(() => expect(app.document.getElementById("agentModelDropdown").disabled).toBe(false));
    app.show("alpha");
    app.window.App.agentChat.syncComposer();
    if (uid === "other") {
      expect(app.files()).toEqual([]);
      expect(app.document.querySelector('#agentQueue [data-state="paused"]')).toBeNull();
      return;
    }
    expect(app.files()).toEqual(["plan.txt"]);
    resume(app);
    await vi.waitFor(() => expect(app.uploads[phase === "upload" ? 1 : 0]?.name).toBe("plan.txt"));
  });

  it.each(["event", "click"])("removes a paused message sent in another tab on %s", async how => {
    const app = await stopWithFile();
    const key = "consensio.sentNotes.v1";
    const note = JSON.parse(app.window.sessionStorage.getItem(saved)).chats[0][1][0].noteId;
    app.window.localStorage.setItem(key, JSON.stringify([[note, "another-request"]]));
    if (how === "event") app.window.dispatchEvent(new app.window.StorageEvent("storage", { key }));
    else app.document.querySelectorAll('#agentQueue [data-state="paused"] .agent-queue-now')[1].click();
    expect(app.input.value).toBe("");
    expect(app.document.querySelector('#agentQueue [data-state="paused"]')).toBeNull();
    expect(app.files()).toEqual([]);
  });

  it.each(["text", "own file", "file alone"])("a new message sends only its own files (%s), then the paused one gets its file", async variant => {
    const app = await stopWithFile();
    if (variant !== "text") app.attach(other);
    app.type(variant === "file alone" ? "" : "Unrelated");
    app.window.sendQuestion();
    if (variant !== "text") {
      await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["other.txt"]));
      expect(app.registry.visible().attachmentMeta.map(file => file.name)).toEqual(["other.txt"]);
      app.uploads[0].store();
    }
    await vi.waitFor(() => expect(app.runs).toHaveLength(2));
    expect(app.runs[1].body.question).toBe(variant === "file alone" ? "other.txt" : "Unrelated");
    expect(app.runs[1].body.file_ids).toHaveLength(variant === "text" ? 0 : 1);
    expect(app.files()).toEqual(["plan.txt"]);
    answer(app.runs[1]);
    await vi.waitFor(() => expect(app.uploads.at(-1)?.name).toBe("plan.txt"));
    app.uploads.at(-1).store();
    await vi.waitFor(() => expect(app.runs).toHaveLength(3));
    expect(app.runs[2].body).toMatchObject({ question: "Check this claim", file_ids: ["f".repeat(32)] });
    expect(app.files()).toEqual([]);
  });

  it.each(["text", "picture", "refused", "connect"])("sends a queued %s to its original chat while I write elsewhere", async variant => {
    const own = variant === "connect";
    const app = own ? await connectTab() : await tab(database());
    const chat = own ? `pc_mac_${CHAT.alpha}` : CHAT.alpha;
    const put = vi.fn(async () => variant !== "refused");
    app.window.App.connectOutbox = { takes: () => false, put, waiting: () => [] };
    app.type("First");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    if (variant !== "text") app.attach(shot);
    app.type("Follow up");
    await app.window.App.agentChat.steer({ afterAnswer: true });
    expect(put).not.toHaveBeenCalled();
    app.show("beta");
    app.type("A private draft");
    app.attach(other);
    answer(app.runs[0], chat, own ? chat : "alpha");
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith(chat, expect.objectContaining({
      id: expect.stringMatching(/^queue-1-/), text: "Follow up",
      ...(own ? { device: "mac", model_id: "plan:claude:m1" } : { body: expect.objectContaining({ bookmark_id: "alpha" }) }),
      files: variant === "text" ? [] : [expect.objectContaining(shot)],
    }), { separate: true });
    expect(app.input.value).toBe("A private draft");
    expect(app.files()).toHaveLength(1);
    if (own) {
      expect(put.mock.calls[0][1].body).toBeUndefined();
      return;
    }
    app.show("alpha");
    app.window.App.agentChat.syncComposer();
    expect(app.files()).toHaveLength(variant === "refused" ? 1 : 0);
    expect(Boolean(app.document.querySelector('#agentQueue [data-state="paused"]'))).toBe(variant === "refused");
  });

  it("leaves two slots for another message and sends three queued pictures in order with their own captions", async () => {
    const app = await tab(database());
    app.type("First");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    for (const name of ["first.png", "second.png", "third.png"]) {
      expect(app.window.App.attachments.freeSlots()).toBe(2);
      app.attach({ ...shot, name });
      app.type(name);
      await app.window.App.agentChat.steer({ afterAnswer: true });
    }
    expect(app.window.App.attachments.freeSlots()).toBe(2);
    for (const [i, name] of ["first.png", "second.png", "third.png"].entries()) {
      answer(app.runs[i]);
      await vi.waitFor(() => expect(app.uploads[i]?.name).toBe(name));
      app.uploads[i].store();
      await vi.waitFor(() => expect(app.runs[i + 1]?.body.question).toBe(name));
      expect(app.runs[i + 1].body.file_ids).toHaveLength(1);
    }
    expect(app.files()).toEqual([]);
  });

  it("steering assigns only newly added files, including before the new run gets its chat id", async () => {
    const app = await stopWithFile();
    app.type("Unrelated");
    app.window.App.agentChat.send();
    app.type("Just words");
    await app.window.App.agentChat.steer();
    app.attach(other);
    app.type("Use the new file");
    await app.window.App.agentChat.steer();
    const queue = app.registry.visible().metadata.queue;
    expect(queue[0].files).toBeUndefined();
    expect(queue[1].fileIds).toEqual([app.window.App.draftFiles.identity(app.window.pendingAttachments.at(-1))]);
    expect(app.files()).toEqual(["plan.txt", "other.txt"]);
    expect(app.uploads).toEqual([]);
  });

  it("restores two separate file references after reload and sends each with the right message in the chosen order", async () => {
    const db = database();
    const first = await stopWithFile(db, true);
    await vi.waitFor(() => expect([...db.records.values()][0]?.[0][1]).toHaveLength(2));
    const app = await tab(db, { [saved]: first.window.sessionStorage.getItem(saved),
      "consensio.draftFiles.v1": first.window.sessionStorage.getItem("consensio.draftFiles.v1") });
    expect(app.files()).toEqual(["plan.txt", "other.txt"]);
    app.document.querySelectorAll('#agentQueue [data-state="paused"]')[1].querySelector(".agent-queue-now").click();
    app.document.querySelector("#agentQueue .agent-queue-all").click();
    await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["other.txt"]));
    app.uploads[0].store();
    await vi.waitFor(() => expect(app.runs[0]?.body.question).toBe("Check the second one"));
    expect(app.files()).toEqual(["plan.txt"]);
    answer(app.runs[0]);
    await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["other.txt", "plan.txt"]));
    app.uploads[1].store();
    await vi.waitFor(() => expect(app.runs[1]?.body.question).toBe("Check this claim"));
    expect(app.files()).toEqual([]);
  });

  it("a replacement with the same name and bytes belongs to neither message without confirmation", async () => {
    const app = await stopWithFile();
    app.window.pendingAttachments = [];
    app.attach();
    app.type("Unrelated");
    await app.window.sendQuestion();
    resume(app);
    await app.settle();
    expect(app.uploads).toEqual([]);
    expect(app.runs).toHaveLength(1);
    expect(app.input.value).toBe("Unrelated");
    expect(app.files()).toEqual(["plan.txt"]);
  });

  it("resuming with a new draft leaves its attachment in the tray", async () => {
    const app = await stopWithFile();
    app.type("Future draft");
    app.attach(other);
    resume(app);
    await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["plan.txt"]));
    expect(app.input.value).toBe("Future draft");
    expect(app.files()).toEqual(["other.txt"]);
    app.uploads[0].store();
    await vi.waitFor(() => expect(app.runs[1]?.body.question).toBe("Check this claim"));
  });

  it("a file replaced during consent prevents the paused upload", async () => {
    const app = await stopWithFile();
    let agree;
    app.window.App.aiConsent = { ensure: () => new Promise(resolve => { agree = resolve; }) };
    resume(app);
    await vi.waitFor(() => expect(agree).toBeTypeOf("function"));
    app.window.pendingAttachments = [];
    app.attach();
    agree(true);
    await app.settle();
    expect(app.uploads).toEqual([]);
    expect(app.runs).toHaveLength(1);
    expect(app.files()).toEqual(["plan.txt"]);
  });

  it("refuses ambiguous overlapping references after reload", async () => {
    const db = database();
    const first = await stopWithFile(db, true);
    await vi.waitFor(() => expect([...db.records.values()][0]?.[0][1]).toHaveLength(2));
    const record = JSON.parse(first.window.sessionStorage.getItem(saved));
    const [a, b] = record.chats[0][1];
    b.fileIds.unshift(a.fileIds[0]);
    const app = await tab(db, { [saved]: JSON.stringify(record),
      "consensio.draftFiles.v1": first.window.sessionStorage.getItem("consensio.draftFiles.v1") });
    resume(app);
    app.type("Unrelated");
    await app.window.sendQuestion();
    await app.settle();
    expect(app.files()).toEqual(["plan.txt", "other.txt"]);
    expect(app.uploads).toEqual([]);
    expect(app.runs).toEqual([]);
    expect(app.input.value).toBe("Unrelated");
  });

  it("the offline outbox receives only the new attachment", async () => {
    const app = await stopWithFile();
    app.attach(other);
    const put = vi.fn(async () => true);
    app.window.App.connectOutbox = { takes: () => true, put, waiting: () => [] };
    app.type("At home");
    await app.window.sendQuestion();
    expect(put).toHaveBeenCalledWith(CHAT.alpha, expect.objectContaining({ text: "At home", files: [other] }), expect.objectContaining({ refused: expect.any(Function) }));
    expect(app.files()).toEqual(["plan.txt"]);
  });
});

async function withOutbox(online) {
  const app = await boot({ scripts: ["static/js/device-store.js", "static/js/connect-outbox.js"], before(w) {
    Object.defineProperty(w, "indexedDB", { value: database() });
    Object.defineProperty(w.navigator, "onLine", { get: () => online });
    w.App.connect = { user: () => "owner", devices: () => [], subscribe() {}, entry: () => null, firstReady: () => null, chat: () => null, sums: async () => ({}) };
  } });
  app.show("alpha");
  const w = app.window, fetch = w.fetch, requests = [];
  w.App.bookmarkUi = { restore: () => app.show("alpha") };
  w.fetch = vi.fn(async (url, opts) => {
    if (url !== "/agent") return fetch(url, opts);
    requests.push(JSON.parse(opts.body));
    return new Response("data: {}", { headers: { "Content-Type": "text/event-stream" } });
  });
  return { ...app, requests, outbox: w.App.connectOutbox, offline() { online = false; }, reconnect() { online = true; w.dispatchEvent(new w.Event("online")); } };
}

it("explains the joined file limit and keeps both offline drafts", async () => {
  const app = await withOutbox(false);
  app.type("First");
  app.attach();
  app.attach();
  await app.window.sendQuestion();
  app.type("Second");
  app.attach();
  await app.window.sendQuestion();
  expect(app.outbox.waiting(CHAT.alpha)).toMatchObject([{ text: "First" }]);
  expect(app.input.value).toBe("Second");
  expect(app.files()).toEqual(["plan.txt"]);
  expect(app.window.App.showPopup).toHaveBeenCalledWith(expect.stringContaining("more than 2 files"));
});

it("keeps a follow-up in its chat when the token refresh goes offline", async () => {
  const app = await withOutbox(true);
  const user = app.window.auth.currentUser, token = user.getIdToken;
  user.getIdToken = async () => {
    if (!app.registry.visible()?.metadata.unsent) return token();
    user.getIdToken = token;
    app.offline();
    throw Object.assign(new Error("network"), { code: "auth/network-request-failed" });
  };
  app.type("Follow up");
  await app.window.sendQuestion();
  expect(app.outbox.waiting(CHAT.alpha)).toMatchObject([{ text: "Follow up" }]);
  expect(app.outbox.waiting("")).toEqual([]);
  app.reconnect();
  await vi.waitFor(() => expect(app.requests).toMatchObject([{ chat_id: CHAT.alpha, bookmark_id: "alpha" }]));
});

it("continues after the last confirmed upload when a send moves to the outbox", async () => {
  const app = await withOutbox(true);
  const w = app.window, fetch = w.fetch, attempts = [];
  w.fetch = vi.fn(async (url, opts) => {
    if (!url.endsWith("/files") || opts?.method !== "POST") return fetch(url, opts);
    const { name } = JSON.parse(opts.body);
    attempts.push(name);
    if (attempts.length === 2) {
      app.offline();
      throw new w.TypeError("Failed to fetch");
    }
    return Response.json({ file: { name, id: String(attempts.length).repeat(32), warnings: [] } });
  });
  app.type("Read both");
  app.attach();
  app.attach({ ...FILE, name: "other.txt", data: "dGV4dA==" });
  await w.sendQuestion();
  expect(app.outbox.waiting(CHAT.alpha)).toMatchObject([{ text: "Read both" }]);
  app.reconnect();
  await vi.waitFor(() => expect(app.requests).toHaveLength(1));
  expect(attempts).toEqual(["plan.txt", "other.txt", "other.txt"]);
  expect(app.requests[0].file_ids).toEqual(["1".repeat(32), "3".repeat(32)]);
});

it.each([true, false])("keeps a second offline message in the field when the reviewers change (first checked: %s)", async checked => {
  const app = await withOutbox(false);
  const check = value => { for (const pref of app.window.App.modelPrefs) app.document.getElementById(pref.checkId).checked = value; };
  check(checked);
  app.type("First");
  await app.window.sendQuestion();
  expect(app.input.value).toBe("");
  check(!checked);
  app.type("Second");
  app.attach();
  await app.window.sendQuestion();
  expect(app.window.App.connectOutbox.waiting(CHAT.alpha).map(item => item.text)).toEqual(["First"]);
  expect(app.input.value).toBe("Second");
  expect(app.files()).toEqual(["plan.txt"]);
  expect(app.window.App.showPopup).toHaveBeenCalledWith("A message with other settings is already waiting here. This one stays in the field.");
});

describe("a message sent while the chosen chat still loads", () => {
  it.each([true, false])("leaves a replacement attachment in the field until the next Send (restoring: %s)", async restoring => {
    const app = await boot();
    app.show("alpha");
    app.registry.beginOpening("beta");
    if (restoring) app.window.App.draftFiles = { restoring: Promise.resolve(), save() {} };
    app.type("Read this");
    app.attach();
    const sending = app.window.sendQuestion();
    await app.settle();
    app.document.querySelector(".attachment-chip-remove").click();
    app.attach({ ...FILE, data: "dGV4dA==" });
    app.show("beta");
    await app.settle();
    expect(app.uploads).toEqual([]);
    await sending;
    expect(app.runs).toEqual([]);
    expect(app.files()).toEqual(["plan.txt"]);
    expect(app.input.value).toBe("Read this");
  });

  it.each(["agent", "compare"])("waits for that chat and goes out once it is there (%s)", async mode => {
    const app = await boot({ mode });
    app.show("alpha");
    app.registry.beginOpening("beta");
    app.type("For beta");
    const sending = app.window.sendQuestion();
    // A second press while it waits is the same message.
    app.window.sendQuestion();
    await app.settle();
    expect(app.runs).toHaveLength(0);
    expect(app.registry.list()).toHaveLength(0);
    expect(app.input.value).toBe("For beta");

    app.show("beta");
    await vi.waitFor(() => expect(app.runs.length).toBeGreaterThan(0));
    if (mode === "agent") expect(app.runs.map(run => run.body.chat_id)).toEqual([CHAT.beta]);
    expect(app.registry.list()).toHaveLength(1);
    expect(app.input.value).toBe("");
    void sending;
  });

  it("never enters the running answer of the chat before", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("Question in alpha");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    expect(app.window.isRunActive()).toBe(true);

    app.registry.beginOpening("beta");
    app.type("For beta");
    // Enter (app-init.js) and the button both read these.
    expect(app.window.isRunActive()).toBe(false);
    expect(app.window.isQueryRequestRunning()).toBe(false);
    expect(app.document.getElementById("sendButton").classList.contains("is-cancel-action")).toBe(false);
    expect(await app.window.App.agentChat.steer()).toBe(false);
    app.window.sendQuestion();
    await app.settle();
    const alpha = app.registry.list()[0];
    expect(alpha.metadata.queue || []).toEqual([]);

    app.show("beta");
    await vi.waitFor(() => expect(app.runs).toHaveLength(2));
    expect(app.runs[1].body).toMatchObject({ chat_id: CHAT.beta, question: "For beta" });
    expect(alpha.metadata.queue || []).toEqual([]);
  });

  it("does not go out when the chat cannot be opened, and the field is back as it was", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("Half a thought about alpha");
    app.window.App.quote.set("A passage of alpha");
    app.attach();
    app.registry.beginOpening("beta");
    expect([app.input.value, app.window.App.quote.text(), app.files()]).toEqual(["", "", []]);
    app.type("For beta");
    const sending = app.window.sendQuestion();
    app.registry.failOpening();
    await sending;
    expect(app.runs).toHaveLength(0);
    expect(app.registry.list()).toHaveLength(0);
    expect([app.input.value, app.window.App.quote.text(), app.files()])
      .toEqual(["Half a thought about alpha", "A passage of alpha", ["plan.txt"]]);
    // Chosen again: what was meant for it waits there.
    app.registry.beginOpening("beta");
    expect(app.input.value).toBe("For beta");
  });

  it("stays with its chat when a third one is chosen, and with its writer when the words changed", async () => {
    const app = await boot();
    app.show("alpha");
    app.registry.beginOpening("beta");
    app.type("For beta");
    const first = app.window.sendQuestion();
    app.registry.beginOpening("gamma");
    await first;
    expect(app.input.value).toBe("");
    app.type("For gamma");
    const second = app.window.sendQuestion();
    app.type("For gamma, and");
    app.show("gamma");
    await second;
    expect(app.runs).toHaveLength(0);
    expect(app.input.value).toBe("For gamma, and");
    app.show("beta");
    expect(app.input.value).toBe("For beta");
  });

  it("never becomes the Stop of an answer that runs in the chosen chat", async () => {
    const app = await boot();
    app.show("beta");
    app.type("Question in beta");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    const beta = app.registry.visible();
    beta.startedAt -= 60000;
    app.show("alpha");
    app.registry.beginOpening("beta");
    const sending = app.window.sendQuestion();
    app.registry.show(beta.runId);
    await sending;
    expect(beta.status).toBe("running");
  });

  it("keeps a waiting message of the chat before out of the chat that loads", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("Question in alpha");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.type("And then this");
    await app.window.sendQuestion();
    const alpha = app.registry.visible();
    expect(alpha.metadata.queue).toHaveLength(1);
    app.registry.beginOpening("beta");
    app.runs[0].resolve({ ok: true, data: { response: "Answer", chat_id: CHAT.alpha, turn_id: "1".repeat(32),
      turn: { id: "1".repeat(32), question: "Question in alpha", consensus: "Answer", mode: "Agent", execution_mode: "agent" },
      bookmark_meta: { id: "alpha" } } });
    await vi.waitFor(() => expect(alpha.status).toBe("succeeded"));
    app.show("beta");
    await app.settle();
    expect(app.runs).toHaveLength(1);
    expect(app.input.value).toBe("");
  });
});

describe("draft markers", () => {
  const keys = app => [...app.window.App.composerDrafts.marked()].sort();

  it("keeps a private response out of the list and storage while a different draft wakes up", async () => {
    const app = await boot({
      scripts: ["static/js/chat-snooze.js", "static/js/run-clock.js", "static/js/inbox.js", "static/js/chat-list.js", "static/js/sidebar-drafts.js"],
      before(win) {
        win.bookmarksData = [{ id: "beta", snooze_until: Date.now() + 60000, snooze_version: 1 }];
        win.document.getElementById("bookmarksContainer").innerHTML =
          '<div class="bookmark" data-id="beta"><p role="button">Beta</p></div>';
      },
    });
    const { inbox, chatList } = app.window.App;
    inbox.setAccess("owner", true);
    app.show("beta");
    app.type("Unsent follow-up");
    app.show("alpha");
    app.type("First question");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold" hidden></div>');
    app.runs[0].handlers.hold.receive({ hold: { id: "a1b2c3d4e5f6", ask: "secret", secret: "TEST_KEY",
      request: "A key?", at: new Date().toISOString(), timeout_seconds: 1800 } });
    app.type("synthetic-value");
    await Promise.resolve();
    expect(keys(app)).toEqual(["beta"]);
    expect(app.document.getElementById("chatDrafts")).toBeNull();
    app.window.bookmarksData[0].snooze_until = Date.now() - 1;
    chatList.sync();
    const menu = app.document.getElementById("chatDrafts");
    expect([...menu.querySelectorAll("button")].map(node => node.textContent)).toEqual(["Beta"]);
    expect(menu.outerHTML).not.toMatch(/synthetic-value|Unsent follow-up/);
    app.show("beta");
    // app-init.js redraws the card when the composer changes owners.
    app.window.App.agentChat.syncComposer();
    expect(app.input.value).toBe("Unsent follow-up");
    expect(keys(app)).toEqual([]);
    expect(app.leave()).not.toContain("synthetic-value");
    expect(app.drafts().beta).toBe("Unsent follow-up");
  });

  it("only lists resumable drafts and removes the sent one even during upload", async () => {
    const app = await boot({ scripts: ["static/js/chat-list.js", "static/js/sidebar-drafts.js"] });
    const list = app.document.getElementById("bookmarksContainer");
    list.innerHTML = ["alpha", "beta", "gamma"].map(id =>
      `<div class="bookmark" data-id="${id}"><p role="button">${id}</p></div>`).join("");
    const saved = list.lastElementChild;
    app.window.App.bookmarkUi = {
      replacePendingBookmarkWithReady: () => list.querySelector(".run-entry").replaceWith(saved),
    };
    const marked = () => [...list.querySelectorAll(".bookmark[data-draft]")].map(row => row.dataset.id).sort();
    app.show("alpha");
    app.type("private words");
    app.show("beta");
    app.type("  \n ");
    app.show("gamma");
    app.type("private follow-up");
    app.attach();
    await Promise.resolve();
    // The one in the field is no news: nothing in the sidebar moves for it.
    expect(keys(app)).toEqual(["alpha"]);
    expect(marked()).toEqual(["alpha"]);
    // Until a page without the field stands in its place.
    const page = open => {
      app.document.body.classList.toggle("is-watch-view", open);
      app.window.dispatchEvent(new app.window.CustomEvent("consensio:view-changed"));
      return Promise.resolve();
    };
    await page(true);
    expect(marked()).toEqual(["alpha", "gamma"]);
    await page(false);
    expect(marked()).toEqual(["alpha"]);
    const menu = app.document.getElementById("chatDrafts");
    expect(menu.outerHTML).not.toMatch(/private|plan\.txt/);
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    expect(marked()).toEqual(["alpha"]);
    expect(keys(app)).toEqual(["alpha"]);
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(app.input.value).toBe("private follow-up"));
    app.show("alpha");
    expect(keys(app)).toEqual(["gamma"]);
    app.type("");
    await Promise.resolve();
    expect(marked()).toEqual(["gamma"]);
    app.window.App.composerDrafts.drop("gamma");
    await Promise.resolve();
    expect(marked()).toEqual([]);
    expect(menu.isConnected).toBe(false);
  });

  it("counts a quote or a file, never a tool selection, key, prefill or temporary chat", async () => {
    const app = await boot({ scripts: ["static/js/temporary-chat.js"] });
    const { composerDrafts, quote, temporaryChat } = app.window.App;
    app.type("Link");
    composerDrafts.prefilled("Link");
    expect(keys(app)).toEqual([]);
    app.type("");
    composerDrafts.setMcp(["tool"]);
    expect(keys(app)).toEqual([]);
    temporaryChat.arm(true);
    app.type("Temporary");
    app.attach();
    expect(keys(app)).toEqual([]);
    app.show("alpha");
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold"><input class="agent-ask-secret-input"></div>');
    app.type("key");
    app.document.getElementById("agentHold").hidden = true;
    expect(keys(app)).toEqual([]);
    app.show("beta");
    composerDrafts.addFiles("alpha", [{ ...FILE, previewOnly: true }]);
    composerDrafts.addFiles("gamma", [FILE]);
    expect(keys(app)).toEqual(["gamma"]);
    app.document.getElementById("agentHold").remove();
    app.show("delta");
    quote.set("Private citation");
    app.show("beta");
    expect(keys(app).sort()).toEqual(["delta", "gamma"]);
    app.show("delta");
    quote.clear();
    app.show("beta");
    expect(keys(app)).toEqual(["gamma"]);
  });

  it.each([false, true])("only preserves an untouched prefill across logout (typed during key prompt: %s)", async privateInput => {
    const app = await boot();
    app.window.App.composerDrafts.prefilled("Example");
    if (privateInput) app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold"><input class="agent-ask-secret-input"></div>');
    app.type("Example");
    app.document.getElementById("agentHold")?.remove();
    app.registry.clearAll("logout");
    expect(app.input.value).toBe(privateInput ? "" : "Example");
    expect(keys(app)).toEqual([]);
    expect(app.leave()).toBeNull();
  });

  it.each(["registration", "reload", "recheck"])("keeps the waiting question during unverified %s", async phase => {
    const app = await boot({ uid: null, before(win) {
      win.auth.currentUser = phase === "registration" ? null : { uid: "waiting", emailVerified: false };
      win.App.expectedSession = () => ({ verified: false, uid: null });
    } });
    const publish = () => app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", {
      detail: { known: true, uid: null },
    }));
    if (phase === "recheck") {
      app.registry.clearAll("logout");
      publish();
    }
    app.type("waiting for the email");
    app.window.auth.currentUser = { uid: "waiting", emailVerified: false };
    app.registry.clearAll("logout");
    // The verification gate restores the guest question before reporting a signed-out state.
    if (phase === "registration") app.type("waiting for the email");
    publish();
    expect(app.input.value).toBe("waiting for the email");
    expect(app.leave()).toBeNull();
  });

  it("keeps a new account's first words while the server is still confirming its chats", async () => {
    const app = await boot();
    app.type("private words");
    app.window.auth.currentUser = { uid: "next" };
    app.registry.clearAll("logout");
    expect(app.input.value).toBe("");
    app.type("the next question");
    app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: { uid: "next" } }));
    expect(app.input.value).toBe("the next question");
    const stored = JSON.parse(app.leave());
    expect(stored.uid).toBe("next");
    expect(stored.drafts).toEqual([["new", "the next question"]]);
  });

  it("never presents a previous account's parked or active draft to the next user", async () => {
    const app = await boot({ stored: JSON.stringify({ uid: "owner", drafts: [["alpha", "private"]] }),
      scripts: ["static/js/chat-list.js", "static/js/sidebar-drafts.js"],
      before(win) {
        win.document.body.insertAdjacentHTML("beforeend", '<button id="newRunButton"></button>');
        win.document.getElementById("bookmarksContainer").innerHTML = '<div class="bookmark" data-id="alpha"><p>Alpha</p></div>';
        win.__consensioAuthState = { known: false };
      },
    });
    const shortcuts = () => [...app.document.querySelectorAll("#chatDrafts button")].map(node => node.dataset.draftKey).sort();
    app.type("Not sent");
    await Promise.resolve();
    expect(shortcuts()).toEqual([]);
    app.window.__consensioAuthState = { known: true, uid: "owner" };
    app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: app.window.__consensioAuthState }));
    await Promise.resolve();
    expect(shortcuts()).toEqual(["alpha"]);
    app.show("alpha");
    await Promise.resolve();
    expect(shortcuts()).toEqual(["new"]);
    expect(keys(app)).toEqual(["new"]);
    app.window.auth.currentUser = { uid: "next" };
    expect(keys(app)).toEqual([]);
    app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: { uid: "next" } }));
    expect(keys(app)).toEqual([]);
    await Promise.resolve();
    expect(shortcuts()).toEqual([]);
    expect(app.document.querySelector(".bookmark[data-draft]")).toBeNull();
    app.type("next user's words");
    expect(keys(app)).toEqual([]);
    app.registry.clearAll("logout");
    expect(keys(app)).toEqual([]);
  });
});

describe("a dictated draft", () => {
  const say = ({ window, input }, text) => {
    window.App.dictated.insert(input, text, input.value.length, input.value.length);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  };

  it("is dictated after another chat and a reload, and only its message is", async () => {
    const first = await boot();
    first.show("alpha");
    say(first, "read the male");
    first.show("beta");
    first.type("Typed");
    expect(first.window.App.dictated.pieces(first.input)).toEqual([]);
    const app = await boot({ stored: first.leave() });
    app.show("beta");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs[0]?.body.question).toBe("Typed"));
    expect(app.runs[0].body).not.toHaveProperty("dictated");
    app.show("alpha");
    expect(app.input.value).toBe("read the male");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs[1]?.body).toMatchObject({ question: "read the male", dictated: true }));
    expect(app.window.App.dictated.pieces(app.input)).toEqual([]);
  });

  it("leaves nothing behind for the words typed after it was discarded", async () => {
    const app = await boot();
    app.show("alpha");
    say(app, "read the male");
    app.type("");
    app.type("read the mail");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs[0]?.body.question).toBe("read the mail"));
    expect(app.runs[0].body).not.toHaveProperty("dictated");
  });
});

describe("the draft of a chat", () => {
  it.each(["send", "edit", "switch"])("waits for the draft’s file after reload (%s)", async action => {
    const db = database();
    const scripts = ["static/js/device-store.js", "static/js/draft-files.js"];
    const marker = "consensio.draftFiles.v1";
    const first = await boot({ scripts, before(w) { Object.defineProperty(w, "indexedDB", { value: db }); } });
    first.show("alpha");
    first.type("Read this");
    first.attach();
    await vi.waitFor(() => expect(db.records.size).toBe(1));
    const gate = Promise.withResolvers();
    const app = await boot({ scripts, stored: first.leave(), before(w) {
      w.sessionStorage.setItem(marker, first.window.sessionStorage.getItem(marker));
      Object.defineProperty(w, "indexedDB", { value: { open() {
        const request = db.open(), delayed = { result: request.result };
        request.onsuccess = () => gate.promise.then(() => delayed.onsuccess());
        return delayed;
      } } });
    } });
    app.show("alpha");
    const restoring = app.window.App.draftFiles.restoring;
    expect(restoring).toBeTruthy();
    expect([app.input.value, app.files()]).toEqual(["Read this", []]);
    const sending = app.window.sendQuestion();
    await app.settle();
    expect(app.registry.list()).toEqual([]);
    if (action === "switch") { app.show("beta"); app.type("Read this"); }
    if (action === "edit") app.type("Read that");
    gate.resolve();
    await restoring;
    if (action !== "send") {
      await sending;
      expect(app.registry.list()).toEqual([]);
      if (action === "switch") { expect(app.files()).toEqual([]); app.show("alpha"); }
      expect(app.files()).toEqual(["plan.txt"]);
      expect(app.input.value).toBe(action === "edit" ? "Read that" : "Read this");
      return;
    }
    await vi.waitFor(() => expect(app.uploads.map(file => file.name)).toEqual(["plan.txt"]));
    app.uploads[0].store();
    await vi.waitFor(() => expect(app.runs[0]?.body).toMatchObject({ chat_id: CHAT.alpha, question: "Read this", file_ids: ["f".repeat(32)] }));
    expect(app.files()).toEqual([]);
  });

  it.each(["ready", "reading", "away"])("leaves a later file in its own draft while writing to the outbox (%s)", async state => {
    let reader;
    const app = await boot({ before(w) { w.FileReader = class { readAsDataURL() { reader = this; } }; } });
    const storing = Promise.withResolvers();
    const put = vi.fn(() => storing.promise);
    const w = app.window;
    w.App.connectOutbox = { takes: () => true, put, waiting: () => [] };
    app.show("alpha");
    app.type("Read this");
    app.attach();
    const sending = w.sendQuestion();
    await vi.waitFor(() => expect(put).toHaveBeenCalledWith(CHAT.alpha, expect.objectContaining({ files: [FILE] }), expect.any(Object)));
    if (state === "away") { app.show("beta"); app.type("Keep this"); }
    if (state === "reading") {
      w.App.attachments.add([new w.File(["new"], "later.txt", { type: "text/plain" })], "drop");
      await vi.waitFor(() => expect(reader).toBeDefined());
    } else app.attach({ ...FILE, name: "later.txt" });
    storing.resolve(true);
    await sending;
    if (reader) {
      reader.result = "data:text/plain;base64,bmV3";
      reader.onload();
      await vi.waitFor(() => expect(w.App.attachments.isImporting()).toBe(false));
    }
    expect(app.files()).toEqual(["later.txt"]);
    expect(put.mock.calls[0][1].files).toEqual([FILE]);
    if (state === "away") {
      expect(app.input.value).toBe("Keep this");
      app.show("alpha");
      expect([app.input.value, app.files()]).toEqual(["", []]);
    }
  });

  it.each(["send", "edit", "switch", "end", "account"])("waits for draft files before steering a running answer (%s)", async action => {
    const app = await boot();
    app.show("alpha");
    app.type("First");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    const { App } = app.window;
    const run = app.registry.visible();
    const restored = Promise.withResolvers();
    App.draftFiles = { restoring: restored.promise, save() {}, keepable: () => true, identity: () => "restored-file" };
    app.type("Read this file");
    const sending = action === "send" ? app.window.sendQuestion() : App.agentChat.steer({ now: true });
    await app.settle();
    expect(app.input.value).toBe("Read this file");
    expect(run.metadata.queue || []).toEqual([]);
    if (action === "switch") { app.show("beta"); app.type("Read this file"); }
    if (action === "edit") app.type("Wait");
    if (action === "end") app.registry.cancel(run.runId, "user");
    if (action === "account") {
      app.registry.clearAll("logout");
      app.window.auth.currentUser = { uid: "other" };
      app.type("Read this file");
    }
    if (!["switch", "account"].includes(action)) App.composerDrafts.addFiles("alpha", [{ ...FILE }]);
    App.draftFiles.restoring = null;
    restored.resolve();
    await sending;
    if (action === "send") {
      expect(run.metadata.queue).toMatchObject([{ text: "Read this file", fileIds: ["restored-file"] }]);
      expect(app.input.value).toBe("");
    } else {
      expect(run.metadata.queue || []).toEqual([]);
      expect(app.input.value).toBe(action === "edit" ? "Wait" : "Read this file");
    }
    expect(app.window.fetch.mock.calls.filter(([url]) => url.endsWith("/notes"))).toEqual([]);
  });

  it.each(["agent", "compare"])("leaves a changed draft for the next deliberate Send after consent (%s)", async mode => {
    for (const change of ["file", "text", "quote", "account"]) {
      const app = await boot({ mode });
      const w = app.window, approval = Promise.withResolvers();
      w.App.aiConsent = { ensure: vi.fn(() => approval.promise) };
      app.type("Original");
      app.attach();
      const sending = w.sendQuestion();
      await vi.waitFor(() => expect(w.App.aiConsent.ensure).toHaveBeenCalled());
      if (change === "file") {
        w.pendingAttachments = [];
        app.attach({ ...FILE, data: "bmV3" });
      }
      if (change === "text") app.type("Other question");
      if (change === "quote") w.App.quote.set("Another passage");
      if (change === "account") {
        app.registry.clearAll("logout");
        w.auth.currentUser = { uid: "other" };
        app.type("Original");
      }
      approval.resolve(true);
      await app.settle();
      expect(app.registry.list().length, change).toBe(0);
      expect(app.runs).toEqual([]);
      expect(app.uploads).toEqual([]);
      expect(app.input.value).toBe(change === "text" ? "Other question" : "Original");
      expect(app.files()).toEqual(change === "account" ? [] : ["plan.txt"]);
      await sending;
    }
  });

  it.each(["agent", "compare"])("preserves a file still being read when consent arrives (%s)", async mode => {
    let reader;
    const app = await boot({ mode, before(w) { w.FileReader = class { readAsDataURL() { reader = this; } }; } });
    const w = app.window;
    const consent = Promise.withResolvers();
    w.App.aiConsent = { ensure: vi.fn(() => consent.promise) };
    app.type("Read this");
    w.sendQuestion();
    await vi.waitFor(() => expect(w.App.aiConsent.ensure).toHaveBeenCalled());
    w.App.attachments.add([new w.File(["new"], "later.txt", { type: "text/plain" })], "drop");
    await vi.waitFor(() => expect(reader).toBeDefined());
    consent.resolve(true);
    await vi.waitFor(() => expect(app.runs.length).toBeGreaterThan(0));
    expect(app.uploads).toEqual([]);
    expect(app.registry.visible().attachments).toEqual([]);
    reader.result = "data:text/plain;base64,bmV3";
    reader.onload();
    await vi.waitFor(() => expect(app.files()).toEqual(["later.txt"]));
  });

  it.each([false, true])("keeps a pending local import and all restored files (background: %s)", async away => {
    let reader;
    const app = await boot({ before(w) {
      w.FileReader = class { readAsDataURL() { reader = this; } };
    } });
    app.show("alpha");
    const w = app.window, picker = app.document.getElementById("attachFileInput");
    Object.defineProperty(picker, "files", { value: [new w.File(["new"], "incoming.txt", { type: "text/plain" })] });
    picker.dispatchEvent(new w.Event("change"));
    await vi.waitFor(() => expect(reader).toBeDefined());
    if (away) app.show("beta");
    w.App.composerDrafts.addFiles("alpha", [FILE, { ...FILE, name: "extra.txt" }]);
    if (!away) expect(app.files()).toEqual(["plan.txt", "extra.txt", "incoming.txt"]);
    reader.result = "data:text/plain;base64,bmV3";
    reader.onload();
    await app.settle();
    if (away) { expect(app.files()).toEqual([]); app.show("alpha"); }
    expect(app.files()).toEqual(["plan.txt", "extra.txt", "incoming.txt"]);
    expect(w.App.attachments.isImporting()).toBe(false);
  });

  it("is put aside with its quote and files, and is there again", async () => {
    const app = await boot();
    app.type("A new question");
    app.show("alpha");
    expect(app.input.value).toBe("");
    app.type("About alpha");
    app.window.App.quote.set([{ text: "First", comment: "Why?" }, { text: "Second", comment: "" }]);
    app.attach();
    app.show("beta");
    expect([app.input.value, app.window.App.quote.text(), app.files()]).toEqual(["", "", []]);
    // Drawn anew (firebase.js openBookmark found a change): nothing moves.
    app.type("About beta");
    app.show("beta");
    expect(app.input.value).toBe("About beta");
    app.show("alpha");
    expect(app.input.value).toBe("About alpha");
    expect(app.window.App.quote.snapshot()).toEqual([{ text: "First", comment: "Why?" }, { text: "Second", comment: "" }]);
    expect(app.files()).toEqual(["plan.txt"]);
    app.registry.clearVisible();
    expect([app.input.value, app.files()]).toEqual(["A new question", []]);
  });

  it("leaves with the message: its files are uploaded once, for its chat", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    // Gone from the field at Send; what is added now is the next message's.
    expect(app.files()).toEqual([]);
    app.attach({ ...FILE, name: "next.txt" });
    app.show("beta");
    app.type("Something else");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.uploads[0].store();
    await vi.waitFor(() => expect(app.runs).toHaveLength(2));
    expect(app.uploads.map(upload => upload.url)).toEqual([`/agent/chats/${CHAT.alpha}/files`]);
    expect(app.runs.map(run => [run.body.chat_id, run.body.file_ids])).toEqual([[CHAT.beta, []], [CHAT.alpha, ["f".repeat(32)]]]);
    app.registry.show(app.registry.list()[0].runId);
    expect(app.files()).toEqual(["next.txt"]);
  });

  it("gets the file of a failed upload back with its reason, beside a newer draft too", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.type("Already the next one");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(app.files()).toEqual(["plan.txt"]));
    expect(app.window.pendingAttachments[0].error).toBe("Page limit: 80 pages.");
    expect(app.input.value).toBe("Already the next one");
  });

  it("keeps a second message reachable after stopping the first upload in a new chat", async () => {
    const app = await boot();
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.type("Then this");
    await app.window.sendQuestion();
    app.registry.cancel(app.registry.visible().runId, "user");
    app.uploads[0].store();
    await app.settle();
    app.window.App.agentChat.syncComposer();
    expect([app.input.value, app.files()]).toEqual(["With a file", ["plan.txt"]]);
    const resume = app.document.querySelector('#agentQueue [data-state="paused"] .agent-queue-now');
    expect(resume).not.toBeNull();
    resume.click();
    await vi.waitFor(() => expect(app.runs[0]?.body).toMatchObject({ question: "Then this", chat_id: CHAT.new, file_ids: [] }));
    expect(app.window.fetch.mock.calls.filter(([url]) => url === "/chats")).toHaveLength(1);
    expect([app.input.value, app.files()]).toEqual(["With a file", ["plan.txt"]]);
  });

  it("comes back whole after a Stop during the upload, and nothing of it is sent", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.registry.cancel(app.registry.visible().runId, "user");
    expect([app.input.value, app.files()]).toEqual(["With a file", ["plan.txt"]]);
    app.uploads[0].store();
    await app.settle();
    expect(app.runs).toEqual([]);
    expect(app.window.fetch.mock.calls.filter(([url]) => String(url).includes("/stop"))).toEqual([]);
    expect([app.input.value, app.files()]).toEqual(["With a file", ["plan.txt"]]);
  });

  it("is nobody else's: a logout or another account takes all of them", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("About alpha");
    app.window.App.quote.set("A passage");
    app.attach();
    app.show("beta");
    app.window.App.quote.set("Another passage");
    app.attach();
    app.registry.clearAll("logout");
    expect([app.window.App.quote.text(), app.files(), app.window.App.composerDrafts.waiting()]).toEqual(["", [], false]);
    app.show("alpha");
    expect(app.input.value).toBe("");
  });

  it("goes with its deleted chat", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("About alpha");
    app.registry.clearVisible();
    app.window.App.composerDrafts.drop("alpha");
    app.show("alpha");
    expect(app.input.value).toBe("");
  });

  it("keeps a full marked draft intact", async () => {
    const app = await boot({ maxFiles: 5 });
    app.show("alpha");
    const data = "A".repeat(4 * Math.ceil(5 * 1024 * 1024 / 3));
    const file = { ...FILE, data, markup: { original: { data } } };
    for (let i = 0; i < 5; i++) app.attach(file);
    app.show("beta");
    app.type("Other words");
    app.show("gamma");
    app.show("alpha");
    expect(app.files()).toHaveLength(5);
  });

  it("restores all files beside a new pick", async () => {
    const app = await boot();
    app.show("beta");
    app.attach();
    app.window.App.composerDrafts.addFiles("beta", [{ ...FILE }, { ...FILE }]);
    expect(app.files()).toHaveLength(3);
    expect(app.window.App.attachments.freeSlots()).toBe(0);
    expect(app.document.getElementById("attachmentLimitNotice")).not.toBeNull();
  });

  it("is kept for the twenty chats left last, and files up to a limit in all", async () => {
    const app = await boot();
    const large = { ...FILE, data: "x".repeat(25 * 1024 * 1024) };
    for (let index = 0; index < 22; index += 1) {
      app.show(`chat-${index}`);
      app.type(`Draft ${index}`);
      if (index > 18) app.attach(large);
    }
    app.show("chat-1");
    expect(app.window.App.showPopup).toHaveBeenCalledWith(expect.stringMatching(/draft.*files|files.*draft/i));
    expect(app.input.value).toBe("Draft 1");
    app.show("chat-0");
    expect(app.input.value).toBe("");
    app.show("chat-19");
    expect([app.input.value, app.files()]).toEqual(["Draft 19", []]);
    app.show("chat-21");
    expect([app.input.value, app.files()]).toEqual(["Draft 21", ["plan.txt"]]);
  });

  it("of a temporary chat ends with it, and comes back when the other chat does not open", async () => {
    const app = await boot({ scripts: ["static/js/temporary-chat.js"] });
    app.type("Written before the switch");
    app.window.App.temporaryChat.arm(true);
    expect(app.input.value).toBe("Written before the switch");
    app.registry.beginOpening("alpha");
    expect(app.input.value).toBe("");
    app.registry.failOpening();
    expect(app.input.value).toBe("Written before the switch");
    app.show("alpha");
    app.registry.clearVisible();
    expect(app.input.value).toBe("");
    expect(app.window.App.composerDrafts.waiting()).toBe(false);
  });
});

describe("the new chat of a project", () => {
  async function start({ projects = ["Shop", "Lisbon"], scripts = [], ...options } = {}) {
    const app = await boot({ scripts: ["static/js/temporary-chat.js", "static/js/chat-list.js", "static/js/chat-projects.js", ...scripts], ...options });
    const { window, document, registry } = app, { chatProjects } = window.App;
    const button = document.createElement("button");
    button.id = "newRunButton";
    button.addEventListener("click", () => registry.clearVisible());
    document.body.append(button);
    chatProjects.adopt(projects.map(name => ({ id: name, name })));
    return { ...app, projects: chatProjects, fresh: () => button.click() };
  }

  it("has words, passages and files of its own, and so have the one of no project and a project that begins", async () => {
    const app = await start();
    const { projects, window } = app, holds = () => [app.input.value, app.files(), window.App.quote.text()];
    app.type("Written in New chat");
    projects.newChat("Shop");
    expect(holds()).toEqual(["", [], ""]);
    app.type("For the shop");
    app.attach();
    window.App.quote.set("Words from elsewhere");
    projects.newChat("Lisbon");
    expect(holds()).toEqual(["", [], ""]);
    projects.startNew();
    expect(holds()).toEqual(["", [], ""]);
    app.type("Something new");
    app.show("alpha");
    expect(holds()).toEqual(["", [], ""]);
    app.fresh();
    expect(holds()).toEqual(["Written in New chat", [], ""]);
    projects.newChat("Shop");
    expect(holds()).toEqual(["For the shop", ["plan.txt"], "Words from elsewhere"]);
    projects.startNew();
    expect(holds()).toEqual(["Something new", [], ""]);
    // The page of a project that is left.
    projects.disarm();
    expect(holds()).toEqual(["Written in New chat", [], ""]);
    app.leave();
    expect(app.drafts()).toEqual({ new: "Written in New chat", "project:": "Something new", "project:Shop": "For the shop" });
    const later = await start({ stored: window.sessionStorage.getItem(STORE) });
    expect(later.window.App.composerDrafts.first()).toBe("Written in New chat");
    later.projects.newChat("Shop");
    expect(later.input.value).toBe("For the shop");
  });

  it("gets the message back that could not be sent", async () => {
    const app = await start();
    const { projects, registry, input } = app;
    projects.newChat("Shop");
    app.type("For the shop");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    // Until it has gone out, a reload finds it there.
    app.leave();
    expect(app.drafts()).toEqual({ "project:Shop": "For the shop" });
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(registry.list()[0].status).toBe("failed"));
    await app.settle();
    expect([input.value, app.window.App.composerDrafts.projectOf(registry.list()[0])]).toEqual(["For the shop", "Shop"]);
    app.fresh();
    expect(input.value).toBe("");
    projects.newChat("Shop");
    expect([input.value, app.files()]).toEqual(["For the shop", ["plan.txt"]]);
  });

  it("is that of the project a message began, as long as that is there", async () => {
    const app = await start({ projects: [] });
    const { projects, registry, input, window } = app, { fetch } = window;
    window.fetch = (url, options) => (url === "/projects" ? Promise.reject(new TypeError("offline")) : fetch(url, options));
    projects.startNew();
    app.type("Plan three days in Lisbon");
    app.attach();
    const id = projects.begin(input.value);
    window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(registry.list()[0].status).toBe("failed"));
    await app.settle();
    const [failed] = registry.list();
    expect([input.value, window.App.composerDrafts.projectOf(failed)]).toEqual(["Plan three days in Lisbon", id]);
    projects.newChat(id);
    expect(input.value).toBe("Plan three days in Lisbon");
    // Nothing of it is left, so the words begin one once more.
    registry.update(failed.runId, run => { run.config = { ...run.config, projectId: null }; });
    projects.disarm();
    expect([projects.about(id), input.value]).toEqual([null, ""]);
    projects.startNew();
    expect(input.value).toBe("Plan three days in Lisbon");
  });

  it("leaves its words to New chat when another device deletes the project, and none when the person does", async () => {
    const app = await start();
    const { projects, input, window } = app;
    projects.newChat("Shop");
    app.type("For the shop");
    projects.lost("Shop", { status: 404, code: "project_not_found" });
    expect(input.value).toBe("For the shop");
    app.leave();
    expect(app.drafts()).toEqual({ new: "For the shop" });
    projects.newChat("Lisbon");
    app.type("For the trip");
    window.App.undoNotice = { show: ({ onExpire }) => ({ settle: onExpire }) };
    projects.remove("Lisbon");
    await projects.settle();
    expect(input.value).toBe("For the shop");
    app.leave();
    expect(app.drafts()).toEqual({ new: "For the shop" });
  });

  it("stands among the drafts under the project's name, which leads to its words", async () => {
    const app = await start({ scripts: ["static/js/sidebar-drafts.js"] });
    const { projects, document, window } = app;
    window.App.watch = { openProject: vi.fn() };
    for (const [begin, words] of [[() => projects.newChat("Shop"), "For the shop"], [projects.startNew, "Something new"], [app.fresh, "In no project"]]) {
      begin();
      app.type(words);
    }
    await app.settle();
    const entries = () => [...document.querySelectorAll("#chatDrafts button")];
    expect(entries().map(button => button.textContent).sort()).toEqual(["New project", "Shop"]);
    expect(document.getElementById("chatDrafts").textContent).not.toMatch(/For the|Something/);
    for (const name of ["Shop", "New project"]) entries().find(button => button.textContent === name).click();
    expect(window.App.watch.openProject.mock.calls.map(([id]) => id)).toEqual(["Shop", ""]);
  });

  it("gives its words to the temporary chat it is turned into", async () => {
    const app = await start();
    app.projects.newChat("Shop");
    app.type("Not for the shop after all");
    app.window.App.temporaryChat.arm(true);
    expect([app.input.value, app.projects.startsIn()]).toEqual(["Not for the shop after all", null]);
    app.leave();
    expect(app.drafts()).toEqual({});
  });
});

describe("unsent input after a deletion elsewhere", () => {
  function gone(app, key = "alpha") {
    app.registry.clearVisible({ unasked: true });
    app.window.App.composerDrafts.drop(key, { rescue: true });
  }

  function openPicker(app) {
    app.document.getElementById("attachFileInput").click = () => {};
    app.document.getElementById("attachUploadOption").click();
  }

  function choose(app) {
    const input = app.document.getElementById("attachFileInput");
    const file = new app.window.File(["plan"], "dialog.txt", { type: FILE.mime });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new app.window.Event("change"));
  }

  it.each(["", "a question"])("keeps a local picker opened before deletion with text %j", async text => {
    const app = await boot();
    app.show("alpha");
    if (text) app.type(text);
    openPicker(app);
    gone(app);
    choose(app);
    await vi.waitFor(() => expect(app.readyFiles()).toEqual(["dialog.txt"]));
    expect(app.input.value).toBe(text);
    expect(app.runs).toEqual([]);
  });

  it("keeps the picker of New and the file still arriving from the deleted chat", async () => {
    const app = await boot();
    openPicker(app);
    app.show("alpha");
    let finish;
    app.window.App.attachments.addRemote(FILE, () => new Promise(resolve => { finish = resolve; }));
    await app.settle();
    gone(app);
    choose(app);
    finish(new app.window.File(["plan"], FILE.name, { type: FILE.mime }));
    await vi.waitFor(() => expect(app.readyFiles().sort()).toEqual(["dialog.txt", FILE.name]));
    expect(app.runs).toEqual([]);
  });

  it.each([false, true])("keeps both local reads only in their own account (switch: %s)", async swap => {
    const app = await boot();
    const { App, File, CustomEvent } = app.window;
    const readers = [];
    app.window.FileReader = class { readAsDataURL() { readers.push(this); } };
    App.attachments.add([new File(["plan"], "new.txt", { type: FILE.mime })], "picker");
    app.show("alpha");
    App.attachments.add([new File(["plan"], "late.txt", { type: FILE.mime })], "picker");
    await vi.waitFor(() => expect(readers).toHaveLength(2));
    gone(app);
    if (swap) {
      app.window.auth.currentUser = { uid: "other" };
      app.window.dispatchEvent(new CustomEvent("consensio:auth-state", { detail: { known: true, uid: "other" } }));
    }
    for (const reader of readers) {
      reader.result = "data:text/plain;base64," + FILE.data;
      reader.onload();
    }
    await app.settle();
    expect(app.files().sort()).toEqual(swap ? [] : ["late.txt", "new.txt"]);
    expect(App.attachments.isImporting()).toBe(false);
  });

  it.each([false, true])("Drive dialogs follow both merged drafts but never a third chat (existing file: %s)", async existing => {
    const app = await boot();
    const { attachments } = app.window.App;
    if (existing) app.attach();
    const inNew = attachments.watchDraft();
    app.show("alpha");
    expect(inNew()).toBe(false);
    app.type("fresh");
    const inAlpha = attachments.watchDraft();
    gone(app);
    expect([inNew(), inAlpha()]).toEqual([true, true]);
    expect(app.input.value).toBe("fresh");
    expect(app.files()).toEqual(existing ? [FILE.name] : []);
    app.show("beta");
    expect([inNew(), inAlpha()]).toEqual([false, false]);
  });

  it("does not hold an update for a stored text draft with an empty Drive tray", async () => {
    const app = await boot();
    app.type("only words");
    app.window.App.attachments.watchDraft();
    app.show("alpha");
    expect(app.window.App.composerDrafts.waiting()).toBe(false);
    expect(app.drafts()).toEqual({ new: "only words" });
  });

  it("does not recover a cancelled upload into New when the person also deletes the chat", async () => {
    const app = await boot();
    const { registry, window } = app;
    const { composerDrafts } = window.App;
    app.type("already in New");
    app.show("alpha");
    app.type("discard this question");
    app.attach();
    window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const run = registry.visible();
    composerDrafts.drop("alpha", { rescue: true });
    app.show("beta");
    // deleteBookmark cancels the upload before clearing its draft.
    registry.blockBookmarkMutation("alpha");
    run.bookmark.deleting = true;
    registry.cancel(run.runId, "bookmark_deleted");
    run.bookmark.deleted = true;
    run.bookmark.deleting = false;
    composerDrafts.drop("alpha");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(run.controllers.query).toBeNull());
    registry.clearVisible();
    expect([app.input.value, app.files()]).toEqual(["already in New", []]);
    expect(app.drafts()).toEqual({ new: "already in New" });
    expect(app.runs).toEqual([]);
  });

  it("stores an unsent follow-up under New if another tab deletes the chat during upload", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("follow-up");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.window.App.composerDrafts.drop("alpha", { rescue: true });
    app.leave();
    expect(app.drafts()).toEqual({ new: "follow-up" });
    app.uploads[0].refuse();
    await app.settle();
  });

  it("keeps a returned question ahead of its queue after external deletion", async () => {
    const app = await boot();
    const { composerDrafts } = app.window.App;
    const context = { bookmark: { id: "alpha" }, config: {}, metadata: {} };
    app.type("latest");
    app.show("alpha");
    gone(app);
    composerDrafts.giveBack(context, { text: "question" });
    composerDrafts.giveBack(context, { text: "queued", after: "question" });
    expect(app.input.value).toBe("question\n\nqueued\n\nlatest");
    expect(app.drafts()).toEqual({ new: app.input.value });
  });

  it("keeps a failed upload with its question and never retries it", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(app.files()).toEqual(["plan.txt"]));
    gone(app);
    await app.settle();
    expect([app.input.value, app.files()]).toEqual(["With a file", ["plan.txt"]]);
    expect(app.drafts()).toEqual({ new: "With a file" });
    expect(app.uploads).toHaveLength(1);
    expect(app.runs).toEqual([]);
  });

  it("keeps a file that is still being imported, even without text", async () => {
    const app = await boot();
    app.attach({ ...FILE, name: "before.txt" });
    app.show("alpha");
    let read;
    app.window.App.attachments.addRemote({ name: "late.txt", mime: "text/plain", size: 4 }, () => new Promise(resolve => { read = resolve; }));
    await app.settle();
    gone(app);
    read(new app.window.File(["plan"], "late.txt", { type: "text/plain" }));
    // As with files already read: what moves over goes in front.
    await vi.waitFor(() => expect(app.window.pendingAttachments[0]?.data).toBe(FILE.data));
    expect(app.files()).toEqual(["late.txt", "before.txt"]);
    expect(app.runs).toEqual([]);
  });

  it.each([true, false])("both imports survive an external deletion (newer first: %s)", async newer => {
    const app = await boot();
    const { App, File } = app.window;
    App.t = (message, { name } = {}) => message.replace("{name}", name);
    App.composerNotice = { show: vi.fn(), clear: vi.fn() };
    let before, after;
    App.attachments.addRemote({ ...FILE, name: "before.txt" }, () => new Promise(resolve => { before = resolve; }));
    app.show("alpha");
    App.attachments.addRemote(FILE, () => new Promise(resolve => { after = resolve; }));
    await app.settle();
    gone(app);
    expect(App.composerNotice.show).not.toHaveBeenCalled();
    const first = () => before(new File(["base"], "before.txt", { type: FILE.mime }));
    const second = () => after(new File(["plan"], FILE.name, { type: FILE.mime }));
    const steps = newer ? [second, first] : [first, second];
    steps[0]();
    await vi.waitFor(() => expect(app.window.pendingAttachments.filter(f => f.loading)).toHaveLength(1));
    expect(App.attachments.isImporting()).toBe(true);
    steps[1]();
    await vi.waitFor(() => expect(App.attachments.isImporting()).toBe(false));
    expect(app.window.pendingAttachments.map(f => [f.name, app.window.atob(f.data)]).sort()).toEqual([["before.txt", "base"], [FILE.name, "plan"]]);
    expect(app.runs).toEqual([]);
  });

  it("keeps an open picker when a failed send has overfilled New without any active read", async () => {
    const app = await boot();
    const { App } = app.window;
    const before = Array.from({ length: App.attachments.maxFiles }, (_, i) => `before-${i}.txt`);
    for (const name of before) app.attach({ ...FILE, name });
    App.composerDrafts.giveBack({ bookmark: { released: true } }, { files: [{ ...FILE, name: "returned.txt" }] });
    expect(app.files()).toEqual(["returned.txt", ...before]);
    app.show("alpha");
    openPicker(app);
    App.showPopup.mockClear();
    gone(app);
    expect(App.showPopup).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) app.document.querySelector(".attachment-chip-remove").click();
    choose(app);
    await vi.waitFor(() => expect(app.readyFiles()).toEqual([...before.slice(1), "dialog.txt"]));
    expect(app.runs).toEqual([]);
  });

  it("keeps the merged Drive picker after removing the last file and revisiting New", async () => {
    const app = await boot();
    app.attach();
    app.show("alpha");
    const stillHere = app.window.App.attachments.watchDraft();
    gone(app);
    expect(stillHere()).toBe(true);
    app.document.querySelector(".attachment-chip-remove").click();
    expect(app.files()).toEqual([]);
    app.show("beta");
    expect(stillHere()).toBe(false);
    app.registry.clearVisible();
    expect(stillHere()).toBe(true);
    app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: { uid: null } }));
    expect(stillHere()).toBe(false);
  });

  it("keeps a full new draft and names the file that could not fit", async () => {
    const app = await boot();
    app.window.App.t = (message, { name } = {}) => message.replace("{name}", name);
    const before = Array.from({ length: app.window.App.attachments.maxFiles }, (_, i) => `before-${i}.txt`);
    for (const name of before) app.attach({ ...FILE, name });
    app.show("alpha");
    app.attach();
    gone(app);
    expect(app.files()).toEqual(before);
    expect(app.window.App.showPopup).toHaveBeenCalledWith(expect.stringContaining(FILE.name));
  });

  it.each(["prefill", "secret", "cleared", "wrong account", "temporary", "deleted here"])("never rescues %s input", async reason => {
    const app = await boot();
    const { composerDrafts } = app.window.App;
    if (reason === "temporary") app.registry.create({ bookmarkId: "alpha", config: { temporary: true } });
    else app.show("alpha");
    if (reason === "prefill") composerDrafts.prefilled("private");
    if (reason === "secret") app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold"><input class="agent-ask-secret-input"></div>');
    app.type("private");
    if (reason === "cleared") app.type("");
    if (reason === "wrong account") app.window.auth.currentUser.uid = "other";
    if (reason === "deleted here") {
      app.registry.clearVisible();
      composerDrafts.drop("alpha");
    } else gone(app);
    expect(app.input.value).toBe("");
    expect(app.leave()).toBeNull();
  });
});

describe("a message that moves on into another chat", () => {
  const move = async (app, words) => {
    const { composerDrafts } = app.window.App;
    const message = words || composerDrafts.lift();
    app.registry.clearVisible();
    composerDrafts.land(message);
    await app.settle();
  };

  it("takes its files and passages along and leaves nothing behind", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("Make it a task");
    app.window.App.quote.set("From alpha");
    app.attach();
    await move(app);
    expect([app.input.value, app.window.App.quote.snapshot(), app.files()]).toEqual(["Make it a task", "From alpha", ["plan.txt"]]);
    app.show("alpha");
    expect([app.input.value, app.window.App.quote.snapshot(), app.files()]).toEqual(["", "", []]);
  });

  it("stands before what waited for a new chat, and never twice", async () => {
    const app = await boot();
    app.type("Started before");
    app.attach({ ...FILE, name: "before.txt" });
    app.show("alpha");
    app.type("Goes along");
    app.attach();
    await move(app);
    expect([app.input.value, app.files()]).toEqual(["Goes along\n\nStarted before", ["plan.txt", "before.txt"]]);
    await move(app, { text: "Goes along" });
    expect(app.input.value).toBe("Goes along\n\nStarted before");
  });

  it("finishes both downloads after moving into a draft with its own loading file", async () => {
    const app = await boot();
    const { attachments } = app.window.App;
    const original = Promise.withResolvers(), incoming = Promise.withResolvers();
    const remote = (name, task) => attachments.addRemote({ name, mime: "text/plain" }, () => task.promise);
    const file = name => new app.window.File([name], name, { type: "text/plain" });
    remote("original.txt", original);
    app.show("alpha");
    remote("incoming.txt", incoming);
    await move(app);
    expect(app.files()).toEqual(["incoming.txt", "original.txt"]);
    original.resolve(file("original.txt"));
    await vi.waitFor(() => expect(app.window.pendingAttachments.find(f => f.name === "original.txt").data).toBeTruthy());
    expect(attachments.isImporting()).toBe(true);
    incoming.resolve(file("incoming.txt"));
    await vi.waitFor(() => expect(attachments.isImporting()).toBe(false));
    expect(app.files().sort()).toEqual(["incoming.txt", "original.txt"]);
    app.show("alpha");
    expect(app.files()).toEqual([]);
  });

  it("moves an unfinished local read without losing the destination's read or blocking Send", async () => {
    const app = await boot();
    const { attachments } = app.window.App;
    const readers = [];
    app.window.FileReader = class { readAsDataURL() { readers.push(this); } };
    const read = name => attachments.add([new app.window.File([name], name, { type: "text/plain" })], "picker");
    read("original.txt");
    app.show("alpha");
    read("incoming.txt");
    await move(app);
    expect(readers).toHaveLength(2);
    for (const reader of readers.reverse()) {
      expect(attachments.isImporting()).toBe(true);
      reader.result = "data:text/plain;base64," + FILE.data;
      reader.onload();
      await app.settle();
    }
    expect(attachments.isImporting()).toBe(false);
    expect(app.files()).toEqual(["incoming.txt", "original.txt"]);
  });

  it("gets a file that is still being read once it is there", async () => {
    const app = await boot();
    app.type("Started before");
    app.attach({ ...FILE, name: "before.txt" });
    app.show("alpha");
    let read;
    app.window.App.attachments.addRemote({ name: "late.txt", mime: "text/plain", size: 4 }, () => new Promise(resolve => { read = resolve; }));
    await app.settle();
    await move(app);
    read(new app.window.File(["plan"], "late.txt", { type: "text/plain" }));
    await vi.waitFor(() => expect(app.window.pendingAttachments.map(file => [file.name, Boolean(file.loading)])).toEqual([["late.txt", false], ["before.txt", false]]));
  });
});

describe("a remote file belongs to its original draft all the way through reading", () => {
  it("ignores the finished download after leaving the chat, returning and removing the placeholder", async () => {
    const app = await boot();
    const { attachments } = app.window.App;
    const download = Promise.withResolvers();
    app.show("alpha");
    attachments.addRemote(FILE, () => download.promise);
    expect(attachments.isImporting()).toBe(true);
    app.show("beta");
    expect(attachments.isImporting()).toBe(false);
    app.show("alpha");
    app.document.querySelector(".attachment-chip-remove").click();
    download.resolve(new app.window.File(["plan"], FILE.name, { type: FILE.mime }));
    await app.settle();
    expect(attachments.isImporting()).toBe(false);
    expect(app.files()).toEqual([]);
    app.show("beta");
    expect(app.files()).toEqual([]);
  });

  it("forgets even an inactive draft on logout during the final read", async () => {
    const app = await boot();
    const { attachments } = app.window.App;
    const started = Promise.withResolvers();
    app.window.FileReader = class {
      readAsDataURL() { started.resolve(this); }
    };
    app.show("alpha");
    attachments.addRemote(FILE, () => new app.window.File(["plan"], FILE.name, { type: FILE.mime }));
    const reader = await started.promise;
    expect(attachments.isImporting()).toBe(true);
    app.show("beta");
    for (const uid of [null, "other"]) {
      app.window.auth.currentUser = uid ? { uid } : null;
      app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: { known: true, uid } }));
    }
    reader.result = "data:text/plain;base64," + FILE.data;
    reader.onload();
    await app.settle();
    for (const chat of ["beta", "alpha"]) {
      app.show(chat);
      expect(app.files()).toEqual([]);
      expect(attachments.isImporting()).toBe(false);
    }
  });
});

describe("a message that fails while another chat is open", () => {
  it("waits in its saved chat with its file, and the chat's row is the saved one again", async () => {
    const app = await boot();
    const settled = vi.fn();
    app.window.App.bookmarkUi = { replacePendingBookmarkWithReady: settled };
    app.show("alpha");
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.show("beta");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(app.registry.list()[0].status).toBe("failed"));
    await app.settle();
    expect([app.input.value, app.files()]).toEqual(["", []]);
    expect(settled).toHaveBeenCalledWith({ id: "alpha", title: "alpha" }, app.registry.list()[0].runId);
    expect(app.drafts()).toEqual({ alpha: "With a file" });
    app.show("alpha");
    expect([app.input.value, app.files()]).toEqual(["With a file", ["plan.txt"]]);
  });

  it("keeps the row of a new chat until its words go out again", async () => {
    const app = await boot();
    app.type("First message\nin full");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.show("beta");
    app.uploads[0].refuse();
    const [failed] = app.registry.list();
    await vi.waitFor(() => expect(failed.status).toBe("failed"));
    await app.settle();
    const rows = () => [...app.document.querySelectorAll(".bookmark.run-entry")].map(row => row.dataset.runId);
    expect(rows()).toEqual([failed.runId]);
    app.document.querySelector(".bookmark.run-entry").click();
    expect([app.input.value, app.files()]).toEqual(["First message\nin full", ["plan.txt"]]);
    // No server has this chat: a reload finds its words in the new chat.
    app.leave();
    expect(app.drafts()).toEqual({ new: "First message\nin full" });

    app.window.App.attachments.exchange(null);
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    expect(app.runs[0].body.question).toBe("First message\nin full");
    expect(rows()).toEqual([app.registry.visible().runId]);
    expect(app.leave()).toBe(null);
  });

  it("keeps its row too when a newer draft stands in its field", async () => {
    const app = await boot();
    app.type("First message");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const run = app.registry.visible();
    app.type("Already the next one");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(run.status).toBe("failed"));
    await app.settle();
    expect([app.input.value, app.files()]).toEqual(["Already the next one", ["plan.txt"]]);
    app.show("alpha");
    app.document.querySelector(".bookmark.run-entry").click();
    expect(app.registry.visible().question).toContain("First message");
    expect(app.input.value).toBe("Already the next one");
  });

  it("keeps the row of a message that stood beside a newer one, also when that one goes out", async () => {
    const app = await boot();
    app.type("First message");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const run = app.registry.visible();
    app.type("Already the next one");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(run.status).toBe("failed"));
    await app.settle();
    app.leave();
    expect(app.drafts()).toEqual({ new: "First message\n\nAlready the next one" });
    app.window.App.attachments.exchange(null);
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    expect(app.runs[0].body.question).toBe("Already the next one");
    const row = app.document.querySelector(`.bookmark.run-entry[data-run-id="${run.runId}"]`);
    row.click();
    expect(app.registry.visible().question).toBe("First message");
    app.leave();
    expect(app.drafts()).toEqual({ new: "First message" });
  });

  it.each(["another chat", "the next message"])("in a saved chat is its draft again once %s takes its place", async next => {
    const app = await boot();
    app.show("alpha");
    app.type("First message");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const run = app.registry.visible();
    app.type("Already the next one");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(run.status).toBe("failed"));
    await app.settle();
    expect(app.input.value).toBe("Already the next one");
    app.window.App.attachments.exchange(null);
    if (next === "another chat") {
      app.show("beta");
      await app.settle();
      expect(app.input.value).toBe("");
      app.show("alpha");
      expect(app.input.value).toBe("First message\n\nAlready the next one");
      return;
    }
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    expect(app.runs[0].body.question).toBe("Already the next one");
    expect(app.input.value).toBe("First message");
  });

  it("has its stored file again when the server refuses the message itself", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.uploads[0].store();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.runs[0].resolve({ ok: false, status: 429, streamed: false, data: { error: "Too many requests." } });
    await vi.waitFor(() => expect(app.input.value).toBe("With a file"));
    expect(app.files()).toEqual(["plan.txt"]);
  });

  it("comes back before the new chat's other draft when it fails on screen", async () => {
    const app = await boot();
    app.type("First message");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    const run = app.registry.visible();
    app.registry.clearVisible();
    app.type("Another idea");
    app.registry.show(run.runId);
    expect(app.input.value).toBe("");
    app.uploads[0].refuse();
    await vi.waitFor(() => expect(run.status).toBe("failed"));
    await app.settle();
    expect(app.input.value.split("\n\n").sort()).toEqual(["Another idea", "First message"]);
    expect(app.document.querySelectorAll(".bookmark.run-entry")).toHaveLength(0);
    app.registry.clearVisible();
    expect(app.input.value).toContain("First message");
  });

  it("finds its waiting messages in full, and the notice leads there", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("Question in alpha");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    const long = "And then this, which is much longer than the sixty characters the notice has room for";
    app.type(long);
    await app.window.sendQuestion();
    expect(app.registry.visible().metadata.queue).toHaveLength(1);
    app.show("beta");
    app.window.openBookmark = vi.fn(id => app.show(id));
    app.runs[0].resolve({ ok: true, data: { response: "Answer", chat_id: CHAT.alpha, turn_id: "1".repeat(32),
      turn: { id: "1".repeat(32), question: "Question in alpha", consensus: "Answer", mode: "Agent", execution_mode: "agent" },
      bookmark_meta: { id: "alpha" } } });
    await vi.waitFor(() => expect(app.window.App.toast).toHaveBeenCalledTimes(1));
    expect(app.input.value).toBe("");
    expect(app.drafts()).toEqual({ alpha: long });
    const [{ message, action }] = app.window.App.toast.mock.calls[0];
    expect(message).toContain("You had opened another chat before the response ended.");
    expect(action.label).toBe("Open chat");
    action.onAction();
    expect(app.window.openBookmark).toHaveBeenCalledWith("alpha");
    expect(app.input.value).toBe(long);
    expect(app.runs).toHaveLength(1);
  });
});

describe("a message to an agent that waits for the user", () => {
  // The pause's answer from the server, once the test gives it.
  async function paused() {
    let decide = null;
    const app = await boot({ before(window) {
      const fetch = window.fetch;
      window.fetch = vi.fn((url, options) => String(url).endsWith("/hold")
        ? new Promise((resolve, reject) => { decide = { over: () => resolve({ ok: false, status: 409,
          json: async () => ({ code: "hold_over", error: "This pause is already over." }) }), lost: () => reject(new TypeError("Failed to fetch")) }; })
        : fetch(url, options));
    } });
    app.show("alpha");
    app.type("Question in alpha");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold" hidden></div>');
    app.runs[0].handlers.hold.receive({ hold: { id: "a1b2c3d4e5f6", reviewer: "Claude", kind: "harm", reason: "Deletes it.",
      step: "rm", step_kind: "step", at: new Date().toISOString(), timeout_seconds: 1800 } });
    // A card takes no answer in its first moment (agent-chat.js settle).
    await vi.waitFor(() => expect(app.document.querySelector("#agentHold [data-settling]")).toBe(null));
    app.type("Keep the folder");
    const sending = app.window.sendQuestion();
    await vi.waitFor(() => expect(decide).not.toBe(null));
    expect(app.input.value).toBe("");
    return { app, sending, decide };
  }

  it.each(["over", "lost"])("comes back before newer words when the pause's answer is %s", async how => {
    const { app, sending, decide } = await paused();
    app.type("And another thing");
    decide[how]();
    await sending;
    expect(app.input.value).toBe("Keep the folder\n\nAnd another thing");
  });

  it.each(["over", "lost"])("stays in its chat when another one is open by then (%s)", async how => {
    const { app, sending, decide } = await paused();
    app.show("beta");
    decide[how]();
    await sending;
    expect(app.input.value).toBe("");
    app.document.querySelector(".bookmark.run-entry").click();
    expect(app.input.value).toBe("Keep the folder");
  });

  it("is in nobody else's field after a logout", async () => {
    const { app, sending, decide } = await paused();
    app.window.auth.currentUser = null;
    app.registry.clearAll("logout");
    decide.lost();
    await sending;
    expect(app.input.value).toBe("");
  });
});

describe("opt-in review before pasted keys enter a draft", () => {
  const marker = "sk-" + "synthetic-only-".repeat(2);
  const assignment = 'EXAMPLE_API_KEY="' + "artificial".repeat(3) + '"';

  async function review(scripts = []) {
    const app = await boot({ scripts: ["static/js/modal-dialog.js", "static/js/composer-paste.js", "static/js/composer-keys.js", ...scripts],
      before(window) {
        window.TextEncoder = TextEncoder;
        window.matchMedia = () => ({ matches: true, addEventListener() {} });
      } });
    const { window, document, input } = app;
    window.localStorage.setItem("consensio.warnOnPaste", "1");
    return { ...app,
      paste(text, target = input) {
        const event = new window.Event("paste", { bubbles: true, cancelable: true });
        event.clipboardData = { types: ["text/plain"], files: [], items: [], getData: kind => kind === "text/plain" ? text : "" };
        target.dispatchEvent(event);
        return event.defaultPrevented;
      },
      dialog: () => document.querySelector('dialog[open][aria-labelledby="pasteTitle"]'),
      choose(value) { this.dialog().querySelector('button[value="' + value + '"]').click(); },
    };
  }

  it("only checks whole lines when enabled and leaves the explicit key card alone", async () => {
    const app = await review();
    app.window.localStorage.clear();
    expect(app.paste(marker)).toBe(false);
    app.window.localStorage.setItem("consensio.warnOnPaste", "1");
    expect(app.paste("Please use " + marker + " in this example.")).toBe(false);
    expect(app.paste("API_KEY=example\nname=" + "a".repeat(40))).toBe(false);
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold"><input class="agent-ask-secret-input"></div>');
    expect(app.paste(marker)).toBe(false);
    expect(app.paste(marker, app.document.querySelector(".agent-ask-secret-input"))).toBe(false);
    expect(app.dialog()).toBeNull();
  });

  it("leaves a selection alone on cancel or an empty result and pastes an example unchanged on request", async () => {
    const app = await review();
    const example = ["~~~", "  export DEMO=" + marker, "~~~"].join("\n");
    app.type("x old y");
    app.input.setSelectionRange(2, 5);
    for (const choice of ["cancel", "remove"]) {
      expect(app.paste(marker)).toBe(true);
      app.choose(choice);
      expect(app.input.value).toBe("x old y");
      expect([app.input.selectionStart, app.input.selectionEnd]).toEqual([2, 5]);
    }
    app.paste(example);
    expect(app.dialog().textContent).not.toContain(marker);
    app.choose("keep");
    expect(app.input.value).toBe("x " + example + " y");
  });

  it("discards the pending insertion across a round trip to another chat or a change of identity", async () => {
    const app = await review();
    app.show("alpha");
    app.type("first draft");
    app.paste(marker);
    const old = app.dialog().querySelector('[value="keep"]');
    app.show("beta");
    expect(app.dialog()).toBeNull();
    app.show("alpha");
    old.click();
    expect(app.input.value).toBe("first draft");
    app.paste(marker);
    const pending = app.dialog().querySelector('[value="keep"]');
    app.window.auth.currentUser.uid = "other";
    app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: { uid: "other" } }));
    expect(app.dialog()).toBeNull();
    pending.click();
    expect(app.input.value).toBe("");
    expect(app.window.App.composerDrafts.marked().size).toBe(0);
    expect(app.leave()).toBeNull();
  });

  it("keeps a waiting edit and pending paste out of shortcuts when another tab reports delivery", async () => {
    const app = await review(["static/js/chat-list.js", "static/js/sidebar-drafts.js"]);
    const { window, document } = app;
    document.getElementById("bookmarksContainer").innerHTML =
      '<div class="bookmark" data-id="beta"><p role="button">Beta</p></div>';
    app.show("beta");
    app.type("Private beta draft");
    app.show("alpha");
    app.type("First");
    window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    const run = app.registry.visible();
    app.type("Waiting words");
    await window.sendQuestion();
    const id = run.metadata.queue[0].noteId;
    document.querySelector("#agentQueue .agent-queue-edit").click();
    const editor = document.querySelector("dialog.agent-note-editor");
    expect(app.paste(marker, editor.querySelector("textarea"))).toBe(true);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new window.Event("visibilitychange"));
    const onlyBeta = () => {
      expect([...window.App.composerDrafts.marked()]).toEqual(["beta"]);
      const menu = document.getElementById("chatDrafts");
      expect([...menu.querySelectorAll("button")].map(node => node.textContent)).toEqual(["Beta"]);
      expect(menu.outerHTML).not.toMatch(/Private|Waiting words|synthetic-only/);
      expect(JSON.stringify(window.sessionStorage)).not.toContain(marker);
    };
    onlyBeta();
    app.runs[0].resolve({ ok: true, data: { response: "Done", chat_id: CHAT.alpha, turn_id: "1".repeat(32),
      turn: { id: "1".repeat(32), question: "First", consensus: "Done", mode: "Agent", execution_mode: "agent" },
      bookmark_meta: { id: "alpha" } } });
    await vi.waitFor(() => expect(app.drafts().alpha).toContain("Waiting words"));
    onlyBeta();
    const key = "consensio.sentNotes.v1";
    window.localStorage.setItem(key, JSON.stringify([[id, "other-request"]]));
    window.dispatchEvent(new window.StorageEvent("storage", { key }));
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new window.Event("visibilitychange"));
    app.choose("cancel");
    editor.querySelector(".confirm-cancel").click();
    await Promise.resolve();
    onlyBeta();
    expect(app.drafts()).toEqual({ beta: "Private beta draft" });
    expect(app.input.value).toBe("");
  });

  it("appends a short paste from outside without replacing a selection", async () => {
    const app = await review();
    app.document.getElementById("agentModelDropdown-menu").hidden = true;
    app.type("existing");
    app.input.select();
    expect(app.paste(marker + "\n text", app.document.body)).toBe(true);
    app.choose("remove");
    expect(app.input.value).toBe("existing text");
  });

  it("abandons a held paste when the field changes or a key card appears", async () => {
    const app = await review();
    app.type("earlier");
    app.paste(marker);
    app.input.value = "later";
    app.choose("keep");
    expect(app.input.value).toBe("later");
    app.paste(marker);
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold"><input class="agent-ask-secret-input"></div>');
    app.choose("keep");
    expect(app.input.value).toBe("later");
  });

  it("reviews outside the field before converting a long paste to a file, keeping each remaining byte", async () => {
    const app = await review();
    app.type("draft");
    // jsdom has no layout for the closed model menu.
    app.document.getElementById("agentModelDropdown-menu").hidden = true;
    const rest = "\r\n\t" + "Long example. ".repeat(700) + "  \r\n";
    expect(app.paste(marker + "\r\n" + rest + assignment, app.document.body)).toBe(true);
    expect(app.files()).toEqual([]);
    expect(app.window.App.attachments.isImporting()).toBe(false);
    expect(app.input.value).toBe("draft");
    app.choose("remove");
    await vi.waitFor(() => expect(app.readyFiles()).toHaveLength(1));
    expect(app.window.atob(app.window.pendingAttachments[0].data)).toBe(rest);
    expect(app.input.value).toBe("draft");
  });

  it("keeps an unresolved paste out of storage, the running request and the queue across reconnect and reload", async () => {
    const app = await review();
    app.show("alpha");
    app.type("First");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    const run = app.registry.visible();
    app.type("Before");
    app.window.dispatchEvent(new app.window.Event("offline"));
    app.paste("\n" + marker + "\n  Indented  \n\n" + assignment + "\nAfter");
    app.window.App.composerDrafts.save();
    app.window.dispatchEvent(new app.window.Event("online"));
    expect(app.input.value).toBe("Before");
    expect(app.drafts().alpha).not.toContain(marker);
    expect(run.metadata.queue || []).toEqual([]);
    expect(app.runs.map(r => r.body.question)).toEqual(["First"]);
    app.choose("remove");
    const kept = "Before\n  Indented  \n\nAfter";
    expect(app.input.value).toBe(kept);
    await app.window.sendQuestion();
    expect(run.metadata.queue.map(item => item.text)).toEqual([kept]);
    app.type("Waiting");
    app.paste(marker);
    const stored = app.leave();
    expect(stored).not.toContain(marker);
    expect(stored).not.toContain(assignment);
    const back = await boot({ stored });
    back.show("alpha");
    expect(back.input.value).toContain("Waiting");
    expect(back.input.value).not.toContain(marker);
  });
});

describe("after a reload", () => {
  it("reattaches a line comment after switching chats and reloading, even if the diff opens before the draft", async () => {
    const scripts = ["static/js/line-notes.js", "static/js/line-selection.js", "static/js/file-diff.js"];
    const showDiff = (app, lines) => app.document.body.appendChild(app.window.App.fileDiff.draw({ lines }, { path: "a.js", source: "alpha:turn" }));
    const before = await boot({ scripts });
    before.show("alpha");
    const diff = showDiff(before, [["+", "here"]]);
    diff.querySelector(".file-diff-number").click();
    const field = diff.querySelector("textarea");
    field.value = "why";
    field.dispatchEvent(new before.window.Event("input"));
    diff.querySelector(".line-note-save").click();
    before.show("beta");
    expect(before.window.App.lineNotes.has()).toBe(false);

    const app = await boot({ scripts, stored: before.leave() });
    const moved = showDiff(app, ["one", "two", "three", "here"].map(text => ["+", text]));
    app.show("alpha");
    expect(moved.querySelector(".is-noted code")?.textContent).toBe("here");
    expect(app.window.App.quote.compose("")).toContain("a.js, line 4\n| +here\n↳ why");
    app.show("beta");
    expect(app.window.App.lineNotes.has()).toBe(false);
  });

  it("each chat and the new one have their words and quotes, not their files", async () => {
    const before = await boot();
    before.type("A new question");
    before.show("alpha");
    before.type("About alpha");
    before.window.App.quote.set([{ text: "A passage", comment: "Why?" }, { text: "Another", comment: "" }]);
    before.attach();
    before.show("beta");
    before.type("About beta");
    before.window.App.quote.set("Beta's passage");
    // The file would be lost: no reload by itself (app-update.js).
    expect(before.window.App.composerDrafts.waiting()).toBe(true);
    const stored = before.leave();
    expect(stored).not.toContain(FILE.data);

    const app = await boot({ stored });
    expect(app.window.App.composerDrafts.first()).toBe("A new question");
    app.input.value = "A new question";
    expect(app.window.App.composerDrafts.waiting()).toBe(false);
    app.show("alpha");
    expect([app.input.value, app.window.App.quote.snapshot(), app.files()])
      .toEqual(["About alpha", [{ text: "A passage", comment: "Why?" }, { text: "Another", comment: "" }], []]);
    app.show("beta");
    expect([app.input.value, app.window.App.quote.snapshot()]).toEqual(["About beta", "Beta's passage"]);
    app.registry.clearVisible();
    expect(app.input.value).toBe("A new question");
  });

  it.each(["agent", "compare"])("reload during upload or preparation keeps the file with its unsent question (%s)", async mode => {
    const db = database(), marker = "consensio.draftFiles.v1";
    const scripts = ["static/js/device-store.js", "static/js/draft-files.js"];
    const preparing = Promise.withResolvers();
    const app = await boot({ mode, scripts, before(w) {
      Object.defineProperty(w, "indexedDB", { value: db });
      const fetch = w.fetch;
      w.fetch = vi.fn((url, options) => url === "/prepare" ? preparing.promise : fetch(url, options));
    } });
    if (mode === "agent") app.show("alpha");
    app.type("With a file");
    app.attach();
    await vi.waitFor(() => expect(db.records.size).toBe(1));
    app.window.sendQuestion();
    if (mode === "agent") await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    else await vi.waitFor(() => expect(app.window.fetch.mock.calls.some(([url]) => url === "/prepare")).toBe(true));
    app.type("And more");
    app.attach({ ...FILE, name: "next.txt" });
    app.leave();
    expect(await app.window.App.draftFiles.flush()).toBe(true);
    const copy = await boot({ mode, scripts, stored: app.leave(), before(w) {
      Object.defineProperty(w, "indexedDB", { value: db });
      w.sessionStorage.setItem(marker, app.window.sessionStorage.getItem(marker));
    } });
    await copy.window.App.draftFiles.restoring;
    if (mode === "agent") copy.show("alpha");
    else copy.input.value = copy.window.App.composerDrafts.first();
    expect(copy.input.value).toBe("With a file\n\nAnd more");
    expect(copy.files()).toEqual(["plan.txt", "next.txt"]);
    expect(copy.runs).toEqual([]);
    if (mode === "agent") app.uploads[0].store();
    else preparing.resolve({ ok: true, json: async () => ({ system_prompt: "" }) });
    await vi.waitFor(() => expect(app.runs.length).toBeGreaterThan(0));
    expect(app.window.App.composerDrafts.files().flatMap(([, files]) => files.map(file => file.name))).toEqual(["next.txt"]);
  });

  it.each(["agent", "compare"])("preserves an overfull returned draft on reload and asks for a choice before sending (%s)", async mode => {
    const db = database(), marker = "consensio.draftFiles.v1";
    const scripts = ["static/js/device-store.js", "static/js/draft-files.js"];
    const app = await boot({ mode, scripts, before(w) {
      Object.defineProperty(w, "indexedDB", { value: db });
    } });
    app.type("Next");
    app.attach({ ...FILE, name: "next.txt" });
    app.window.App.composerDrafts.giveBack({ bookmark: { released: true } },
      { text: "Compare", files: [{ ...FILE }, { ...FILE, name: "terms.txt" }] });
    const files = ["plan.txt", "terms.txt", "next.txt"];
    expect(app.files()).toEqual(files);
    expect(await app.window.App.draftFiles.flush()).toBe(true);
    const copy = await boot({ mode, scripts, stored: app.leave(), before(w) {
      Object.defineProperty(w, "indexedDB", { value: db });
      w.sessionStorage.setItem(marker, app.window.sessionStorage.getItem(marker));
    } });
    await copy.window.App.draftFiles.restoring;
    copy.input.value = copy.window.App.composerDrafts.first();
    expect(copy.files()).toEqual(files);
    copy.window.sendQuestion();
    await vi.waitFor(() => expect(copy.window.App.toast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "You can attach up to 2 files per question." })));
    expect(copy.registry.list()).toEqual([]);
    expect(copy.files()).toEqual(files);
    expect(copy.input.value).toBe("Compare\n\nNext");
    copy.document.querySelector(".attachment-chip-remove").click();
    copy.window.sendQuestion();
    await vi.waitFor(() => expect(copy.registry.list()).toHaveLength(1));
  });

  it("stopping Compare during preparation from another chat returns the whole message to the original", async () => {
    const app = await boot({ mode: "compare", before(w) {
      const fetch = w.fetch;
      w.fetch = vi.fn((url, options) => url === "/prepare" ? new Promise(() => {}) : fetch(url, options));
    } });
    app.type("Compare this");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.window.fetch.mock.calls.some(([url]) => url === "/prepare")).toBe(true));
    const run = app.registry.visible();
    app.show("beta");
    app.type("For beta");
    app.registry.cancel(run.runId, "user");
    expect([app.input.value, app.files()]).toEqual(["For beta", []]);
    app.registry.show(run.runId);
    expect([app.input.value, app.files()]).toEqual(["Compare this", ["plan.txt"]]);
  });

  it("a message on its way is a draft until the request goes out", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.type("The next one");
    app.leave();
    expect(app.drafts()).toEqual({ alpha: "With a file\n\nThe next one" });
    app.uploads[0].store();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    expect(app.drafts()).toEqual({ alpha: "The next one" });
    app.type("");
    expect(app.window.sessionStorage.getItem(STORE)).toBe(null);
  });

  it("so are the messages that wait behind it", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("With a file");
    app.attach();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
    app.type("And then this");
    await app.window.App.agentChat.steer();
    expect(app.input.value).toBe("");
    app.leave();
    expect(app.drafts()).toEqual({ alpha: "With a file\n\nAnd then this" });
  });

  it.each([false, true])("returns a refused comparison and its file beside the next draft (away: %s)", async away => {
    const prepare = Promise.withResolvers();
    const app = await boot({ mode: "compare", before(w) {
      const fetch = w.fetch;
      w.fetch = vi.fn((url, options) => url === "/prepare" ? prepare.promise : fetch(url, options));
    } });
    app.type("Compare this");
    app.attach();
    const sending = app.window.sendQuestion();
    await vi.waitFor(() => expect(app.window.fetch.mock.calls.some(([url]) => url === "/prepare")).toBe(true));
    const run = app.registry.visible();
    app.type("And this");
    app.attach({ ...FILE, name: "next.txt" });
    if (away) { app.show("beta"); app.type("For beta"); }
    prepare.resolve({ ok: false, status: 429, json: async () => ({ detail: { error_code: "usage_limit" } }) });
    await sending;
    expect(run.status).toBe("failed");
    if (away) {
      expect([app.input.value, app.files()]).toEqual(["For beta", []]);
      app.registry.show(run.runId);
    }
    expect([app.input.value, app.files()]).toEqual(["Compare this\n\nAnd this", ["plan.txt", "next.txt"]]);
    app.leave();
    expect(app.drafts().new).toBe("Compare this\n\nAnd this");
  });

  it("a comparison on its way is the new chat's draft until the models are asked", async () => {
    let prepared = null;
    const app = await boot({ mode: "compare", before(window) {
      const fetch = window.fetch;
      window.fetch = vi.fn((url, options) => url === "/prepare"
        ? new Promise(resolve => { prepared = () => resolve({ ok: true, json: async () => ({ system_prompt: "" }) }); }) : fetch(url, options));
    } });
    app.type("Compare this");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(prepared).not.toBe(null));
    app.leave();
    expect(app.drafts()).toEqual({ new: "Compare this" });
    prepared();
    await vi.waitFor(() => expect(app.runs.length).toBeGreaterThan(0));
    expect(app.window.sessionStorage.getItem(STORE)).toBe(null);
  });

  it("nothing of an account is there for another one, or for nobody", async () => {
    const before = await boot();
    before.type("A new question");
    const stored = before.leave();
    const other = await boot({ stored, uid: "somebody" });
    expect(other.window.App.composerDrafts.first()).toBe("");
    other.leave();
    expect(other.window.sessionStorage.getItem(STORE)).toBe(null);

    // The session this browser remembered has ended meanwhile (firebase.js).
    const ended = await boot({ stored });
    ended.input.value = ended.window.App.composerDrafts.first();
    expect(ended.input.value).toBe("A new question");
    ended.registry.clearAll("logout");
    expect(ended.input.value).toBe("");
    expect(ended.window.sessionStorage.getItem(STORE)).toBe(null);

    const out = await boot({ stored });
    out.show("alpha");
    out.type("About alpha");
    out.window.auth.currentUser = null;
    out.registry.clearAll("logout");
    expect(out.leave()).toBe(null);
  });

  describe("a session that ended elsewhere", () => {
    const state = (app, uid) => {
      app.window.auth.currentUser = uid ? { uid, getIdToken: async () => "token" } : null;
      app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: { known: true, uid } }));
    };
    // firebase.js, when Firebase names nobody any more.
    async function ended(app) {
      const kept = app.window.App.composerDrafts.setAside();
      app.registry.clearAll("logout");
      app.type("");
      state(app, null);
      return kept;
    }

    it.each(["owner", "other"])("only the original account gets an interrupted upload back (%s)", async uid => {
      const app = await boot({ scripts: ["static/js/device-store.js", "static/js/draft-files.js"], before(w) {
        Object.defineProperty(w, "indexedDB", { value: database() });
      } });
      app.window.dispatchEvent(new app.window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: "owner" } }));
      await vi.waitFor(() => expect(app.document.getElementById("agentModelDropdown").disabled).toBe(false));
      app.show("alpha");
      app.type("Read this file");
      app.attach();
      app.window.sendQuestion();
      await vi.waitFor(() => expect(app.uploads).toHaveLength(1));
      app.window.auth.currentUser = null;
      await ended(app);
      state(app, uid);
      app.show("alpha");
      expect([app.input.value, app.files()]).toEqual(uid === "owner" ? ["Read this file", ["plan.txt"]] : ["", []]);
      expect(app.runs).toEqual([]);
    });

    it("gives its writer the words back, and nobody else sees that they are there", async () => {
      const app = await boot();
      state(app, "owner");
      app.show("alpha");
      app.type("About alpha");
      app.registry.clearVisible();
      app.type("A new question");
      expect(await ended(app)).toBe(true);
      expect(app.input.value).toBe("");
      // Whoever sits there now finds nothing in the browser's store.
      expect(Object.keys(app.window.sessionStorage)).toEqual([]);
      state(app, "owner");
      expect(app.input.value).toBe("A new question");
      expect(app.drafts()).toMatchObject({ alpha: "About alpha", new: "A new question" });
    });

    it("gives files and quotes back too, of the chat on screen and of the others", async () => {
      const app = await boot({ scripts: ["static/js/device-store.js", "static/js/draft-files.js"] });
      state(app, "owner");
      app.show("alpha");
      app.attach();
      app.window.App.quote.set([{ text: "First", comment: "Why?" }]);
      const quote = app.window.App.quote.text();
      app.registry.clearVisible();
      app.attach();
      app.window.pendingAttachments.push({ name: "drive.pdf", size: 3, data: "AAA", origin: { source: "google_drive" } });
      const names = app.files().slice(0, 1);
      expect(await ended(app)).toBe(true);
      expect([app.files(), app.window.App.quote.text()]).toEqual([[], ""]);
      state(app, "owner");
      expect(app.files()).toEqual(names);
      app.show("alpha");
      expect([app.files(), app.window.App.quote.text()]).toEqual([names, quote]);
    });

    it("leads back into the chat, and not over something begun meanwhile", async () => {
      for (const [typed, opened] of [["", 1], ["Something else", 0]]) {
        const app = await boot();
        app.window.openBookmark = vi.fn();
        state(app, "owner");
        app.show("alpha");
        app.type("About alpha");
        await ended(app);
        app.type(typed);
        state(app, "owner");
        expect(app.window.openBookmark).toHaveBeenCalledTimes(opened);
        expect(app.input.value).toBe(typed);
        app.show("alpha");
        expect(app.input.value).toBe("About alpha");
      }
    });

    it("ends with another account, and after a day", async () => {
      const app = await boot();
      state(app, "owner");
      app.type("Mine");
      await ended(app);
      state(app, "somebody");
      expect(app.input.value).toBe("");
      state(app, null);
      state(app, "owner");
      expect(app.input.value).toBe("");

      app.type("Mine");
      await ended(app);
      vi.spyOn(app.window.Date, "now").mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
      state(app, "owner");
      expect(app.input.value).toBe("");
    });

    it("keeps no temporary chat and no key", async () => {
      const app = await boot();
      state(app, "owner");
      app.window.App.temporaryChat = { armed: () => true };
      app.window.dispatchEvent(new app.window.CustomEvent("consensio:temporary-chat"));
      app.type("Nobody else's");
      expect(await ended(app)).toBe(false);
    });
  });

  it("nothing of a temporary chat was ever stored", async () => {
    const app = await boot({ scripts: ["static/js/temporary-chat.js"] });
    app.type("Written before the switch");
    app.leave();
    app.window.App.temporaryChat.arm(true);
    expect(app.window.sessionStorage.getItem(STORE)).toBe(null);
    app.type("In confidence");
    app.leave();
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.type("A follow-up in confidence");
    app.registry.beginOpening("alpha");
    app.leave();
    expect(app.window.sessionStorage.getItem(STORE)).toBe(null);
    expect(app.window.App.composerDrafts.waiting()).toBe(true);
  });

  it("but words typed after Compare turned the switch off are", async () => {
    const app = await boot({ scripts: ["static/js/temporary-chat.js"] });
    app.window.App.temporaryChat.arm(true);
    app.window.App.runMode.set("compare");
    expect(app.window.App.temporaryChat.armed()).toBe(false);
    app.type("For the comparison");
    app.leave();
    expect(app.drafts()).toEqual({ new: "For the comparison" });
  });

  it("words typed while the agent asks for a key were not stored", async () => {
    const app = await boot();
    app.show("alpha");
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold"><input class="agent-ask-secret-input"></div>');
    app.type("sk-not-for-the-store");
    expect(app.leave()).toBe(null);
    app.document.getElementById("agentHold").hidden = true;
    // The card can time out or be answered in another tab before pagehide.
    expect(app.leave()).toBe(null);
    app.show("beta");
    expect(app.leave()).toBe(null);
    app.show("alpha");
    expect(app.input.value).toBe("sk-not-for-the-store");
    app.type("Something else");
    expect(app.leave()).toContain("Something else");
  });

  it("nor were they when another chat was opened over them", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("Question in alpha");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold" hidden></div>');
    app.runs[0].handlers.hold.receive({ hold: { id: "a1b2c3d4e5f6", ask: "secret", secret: "API_KEY", request: "The key?",
      at: new Date().toISOString(), timeout_seconds: 1800 } });
    expect(app.document.querySelector("#agentHold:not([hidden]) .agent-ask-secret-input")).not.toBe(null);
    app.type("sk-not-for-the-store");
    app.registry.beginOpening("beta");
    app.type("About beta");
    expect(String(app.leave())).not.toContain("sk-not-for-the-store");
    app.show("beta");
    // app-init.js does this with every input; the card goes with its chat.
    app.window.App.agentChat.syncComposer();
    expect(String(app.leave())).not.toContain("sk-not-for-the-store");
    expect(app.drafts()).toEqual({ beta: "About beta" });
    expect(app.window.App.composerDrafts.waiting()).toBe(true);
    app.document.querySelector(".bookmark.run-entry").click();
    expect(app.input.value).toBe("sk-not-for-the-store");
    expect(String(app.leave())).not.toContain("sk-not-for-the-store");
  });

  it.each([false, true])("drops a possible key on expiry even in a hidden chat (%s)", async hidden => {
    const app = await boot();
    app.show("alpha");
    app.type("Question in alpha");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold" hidden></div>');
    const receive = app.runs[0].handlers.hold.receive;
    const card = { id: "a1b2c3d4e5f6", ask: "secret", secret: "TEST_KEY", request: "A key?",
      at: new Date().toISOString(), timeout_seconds: 1800 };
    app.type("Ordinary draft");
    receive({ hold: card });
    receive({ hold: null, id: card.id, decision: "timeout" });
    expect(app.input.value).toBe("Ordinary draft");
    receive({ hold: { ...card, id: "b1b2c3d4e5f6" } });
    app.type("Ordinary draft synthetic-value-A");
    receive({ hold: { ...card, id: "b1b2c3d4e5f6" } });
    expect(String(app.leave())).not.toContain("synthetic-value-A");
    expect(app.drafts().alpha).toBe("Ordinary draft");
    if (hidden) {
      app.show("beta");
      app.type("About beta");
    }
    receive({ hold: null, id: "b1b2c3d4e5f6", decision: "timeout" });
    if (hidden) {
      expect(app.input.value).toBe("About beta");
      app.document.querySelector(".bookmark.run-entry").click();
    }
    expect(app.input.value).toBe("Ordinary draft");
    expect(String(app.leave())).not.toContain("synthetic-value-A");
  });

  it("keeps the original words across a failed decline but drops them with a deleted chat", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("Question in alpha");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    const run = app.registry.visible();
    app.document.body.insertAdjacentHTML("beforeend", '<div id="agentHold" hidden></div>');
    const receive = app.runs[0].handlers.hold.receive;
    const card = { id: "a1b2c3d4e5f6", ask: "secret", secret: "TEST_KEY", request: "A key?",
      at: new Date().toISOString(), timeout_seconds: 1800 };
    app.type("My draft");
    receive({ hold: card });
    app.type("My draft synthetic-value-B");
    app.window.App.composerDrafts.discardSecret(run, { pending: true });
    expect(app.input.value).toBe("My draft");
    app.type("My draft synthetic-value-C");
    expect(String(app.leave())).not.toContain("synthetic-value");
    expect(app.drafts().alpha).toBe("My draft");
    app.show("beta");
    app.window.App.composerDrafts.drop("alpha");
    receive({ hold: null, id: card.id, decision: "timeout" });
    app.leave();
    expect(app.drafts().alpha).toBeUndefined();
  });

  it("a link's question wins over the stored draft, which comes back after it", async () => {
    const app = await boot({ stored: JSON.stringify({ uid: "owner", drafts: [["new", "Half a thought"]] }) });
    app.input.value = "From a link";
    app.window.App.composerDrafts.prefilled("From a link");
    app.leave();
    expect(app.drafts()).toEqual({ new: "Half a thought" });
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    expect(app.runs[0].body.question).toBe("From a link");
    app.registry.clearVisible();
    expect(app.input.value).toBe("Half a thought");
  });
});

describe("the store", () => {
  it.each([["blocked", "SecurityError"], ["full", "QuotaExceededError"]])("that is %s breaks nothing", async (_, name) => {
    const app = await boot({ before(window) {
      const fail = () => { throw new window.DOMException("no", name); };
      if (name === "SecurityError") Object.defineProperty(window, "sessionStorage", { configurable: true, get: fail });
      else window.Storage.prototype.setItem = fail;
    } });
    app.show("alpha");
    app.type("About alpha");
    app.show("beta");
    app.window.dispatchEvent(new app.window.Event("pagehide"));
    // Only this page has the words: it is not reloaded by itself.
    expect(app.window.App.composerDrafts.waiting()).toBe(true);
    app.show("alpha");
    expect(app.input.value).toBe("About alpha");
    app.window.sendQuestion();
    await vi.waitFor(() => expect(app.runs).toHaveLength(1));
    app.registry.clearAll("logout");
  });

  it("takes whole drafts up to its limit, the newest first", async () => {
    const app = await boot();
    app.show("alpha");
    app.type("a".repeat(150000));
    app.show("beta");
    app.type("b".repeat(150000));
    app.show("gamma");
    app.type("Short");
    app.leave();
    expect(Object.entries(app.drafts()).map(([key, text]) => [key, text.length])).toEqual([["beta", 150000], ["gamma", 5]]);
    expect(app.window.App.composerDrafts.waiting()).toBe(true);
    app.show("alpha");
    expect(app.input.value).toHaveLength(150000);
  });

  it("with something else in it is ignored", async () => {
    for (const stored of ["{", "7", '{"uid":"owner","drafts":7}', '{"uid":"owner","drafts":[null,["new"],["new",3]]}']) {
      const app = await boot({ stored });
      expect(app.window.App.composerDrafts.first()).toBe("");
    }
  });
});
