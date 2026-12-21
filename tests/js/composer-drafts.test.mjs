/**
 * The composer belongs to a chat (composer-drafts.js).
 *
 * What is typed, quoted and attached for one chat never goes out in another:
 * the field changes with the chat at the click, a message sent while the
 * chosen chat still loads waits for it, and a load that fails brings the
 * field back as it was. The real send paths run; only the network is a stub.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const BODY = `<div class="chat-input-container"><figure id="composerQuote" hidden><blockquote id="composerQuoteText"></blockquote>
    <button id="composerQuoteRemove"></button></figure><div id="attachmentBar"></div>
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

async function boot({ mode = "agent", scripts = [], before } = {}) {
  const runs = [];
  const uploads = [];
  let app = null;
  app = loadScripts(["static/js/user-settings.js", "static/js/run-mode.js", "static/js/run-registry.js",
    "static/js/composer-drafts.js", "static/js/token-budget.js", "static/js/model-picker.js", "static/js/request-deadline.js",
    "static/js/agent-activity.js", "static/js/composer-quote.js", "static/js/attachments.js", "static/js/agent-workspace.js",
    ...scripts, "static/js/agent-chat.js", "static/js/run-view.js", "static/js/query-send.js"], {
    body: BODY,
    before(window) {
      window.isUserPlus = true;
      window.auth = { currentUser: { uid: "owner", emailVerified: true, getIdToken: async () => "token" } };
      window.App = {
        agentAccess: { uid: "owner", allowed: true }, showPopup: vi.fn(), toast: vi.fn(), state: { set() {} },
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
      window.streamSSERequest = vi.fn((url, body) => new Promise(resolve => runs.push({ url, body, resolve })));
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
    settle: () => new Promise(resolve => setTimeout(resolve, 20)),
    // Two sends this close together are one gesture (run-registry.js claimStartAction).
    apart: () => new Promise(resolve => setTimeout(resolve, 460)),
  };
}

describe("a message sent while the chosen chat still loads", () => {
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

    await app.apart();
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

describe("the draft of a chat", () => {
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
    await app.apart();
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

  it("is kept for the twenty chats left last, and files up to a limit in all", async () => {
    const app = await boot();
    const large = { ...FILE, data: "x".repeat(25 * 1024 * 1024) };
    for (let index = 0; index < 22; index += 1) {
      app.show(`chat-${index}`);
      app.type(`Draft ${index}`);
      if (index > 18) app.attach(large);
    }
    app.show("chat-1");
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
