import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// query-send.js runs Compare only: the chosen models answer
// side by side, each finished answer is saved to the comparison's bookmark,
// and nothing continues a chat or writes a consensus (that pipeline runs on
// the server for Watches, the API and topics).
const BODY = `
  <div id="attachmentBar" data-compare-bytes="6291456"></div>
  <textarea id="questionInput"></textarea>
  <button id="sendButton"></button>
  <input type="checkbox" id="reasoningToggle">
  <input type="checkbox" id="openaiCheck" checked>
  <select id="openaiSelect"><option value="gpt-x" selected>GPT X</option></select>
  <input type="checkbox" id="geminiCheck" checked>
  <select id="geminiSelect"><option value="gemini-x" selected>Gemini X</option></select>
`;

function boot() {
  const user = { uid: "owner", getIdToken: vi.fn(async () => "token") };
  const harness = loadScripts(["static/js/run-registry.js", "static/js/dictated-text.js", "static/js/composer-drafts.js", "static/js/query-send.js"], {
    body: BODY,
    before(window) {
      window.auth = { currentUser: user };
      window.App = {
        authState: { generation: 1, snapshot: () => ({ uid: user.uid, generation: 1 }) },
        modelPrefs: [
          { key: "OpenAI", endpoint: "/ask_openai", responseId: "openaiResponse", checkId: "openaiCheck", selectId: "openaiSelect" },
          { key: "Gemini", endpoint: "/ask_gemini", responseId: "geminiResponse", checkId: "geminiCheck", selectId: "geminiSelect" },
        ],
        userSettings: { get: () => "" },
        state: { set: vi.fn() },
        getSelectedModelCount: () => 2,
        trackAppEvent: vi.fn(), trackAsk: vi.fn(), trackAnswer: vi.fn(),
        showPopup: vi.fn(),
      };
      window.fetch = vi.fn(async url => ({
        ok: true, status: 200,
        json: async () => (url === "/prepare" ? { system_prompt: "Server prompt" } : {}),
      }));
      window.App.readJson = response => response.json();
      window.streamSSERequest = vi.fn(async (url, payload) => ({
        ok: true, status: 200, streamed: true,
        data: { response: `Answer from ${url}`, completion: "complete", sources: [] },
      }));
      window.saveBookmark = vi.fn(async () => ({}));
    },
  });
  return { ...harness, user, registry: harness.window.App.runRegistry };
}

describe("Compare: the one run the browser starts besides Agent", () => {
  it("sends where the browser blocks storage", async () => {
    const { window, document, dom } = boot();
    Object.defineProperty(window, "localStorage", { get() { throw new window.DOMException("blocked", "SecurityError"); } });
    document.getElementById("questionInput").value = "Which is right?";
    await window.sendQuestion();
    expect(window.streamSSERequest).toHaveBeenCalledTimes(2);
    dom.window.close();
  });

  it("asks every chosen model, saves each answer and never writes a consensus", async () => {
    const { window, document, registry, dom } = boot();
    // A saved chat on screen is not continued: a comparison is a chat of its own.
    registry.selectConversationBasis({ chatId: "c".repeat(32), turnId: "t".repeat(32), bookmarkId: "saved",
      question: "Earlier", consensus: "Saved consensus", executionMode: "consensus" });
    document.getElementById("questionInput").value = "Which is right?";
    await window.sendQuestion();

    const prepare = window.fetch.mock.calls.find(([url]) => url === "/prepare");
    expect(JSON.parse(prepare[1].body)).toMatchObject({ run_mode: "compare", question: "Which is right?" });
    expect(JSON.parse(prepare[1].body)).not.toHaveProperty("context");
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/prepare"]);

    const urls = window.streamSSERequest.mock.calls.map(([url]) => url);
    expect(urls.sort()).toEqual(["/ask_gemini", "/ask_openai"]);
    for (const [, payload] of window.streamSSERequest.mock.calls) {
      expect(payload).toMatchObject({ run_mode: "compare", system_prompt: "Server prompt" });
      expect(payload).not.toHaveProperty("context");
      expect(payload).not.toHaveProperty("chat_id");
      expect(payload).not.toHaveProperty("context_version_id");
    }
    expect(urls).not.toContain("/consensus");

    const run = registry.visible();
    expect(run.status).toBe("succeeded");
    expect(run.config.agentMode).toBe(false);
    expect(run.basis).toBeNull();
    expect(run.historyTurns).toEqual([]);
    expect(run.conversationLockKey).toBe("");
    expect(run.consensus.status).toBe("idle");
    expect(window.saveBookmark).toHaveBeenCalledTimes(2);
    expect(window.saveBookmark.mock.calls.every(call => call[4] === "")).toBe(true);
    expect(window.App.trackAnswer).toHaveBeenCalledWith(run, "ok");
    expect(window.App).not.toHaveProperty("skipModel");
    expect(window.App).not.toHaveProperty("executeConsensusRun");
    dom.window.close();
  });

  it.each(["read", "missing", "other words"])("waits for a file still being read and goes by itself, once (%s)", async what => {
    const { window, document, dom } = boot();
    const field = document.getElementById("questionInput"), read = Promise.withResolvers();
    let importing = true;
    window.App.attachments = { isImporting: () => importing, imported: () => read.promise };
    window.updateQuestionInputAccess = vi.fn(() => true);
    field.value = "What is this?";
    const sent = window.sendQuestion();
    await window.sendQuestion();
    expect([window.App.sendWaits(), window.streamSSERequest.mock.calls.length, window.App.showPopup.mock.calls.length]).toEqual([true, 0, 0]);
    if (what === "other words") field.value = "And this?";
    importing = false;
    read.resolve(what !== "missing");
    await sent;
    expect([window.App.sendWaits(), window.streamSSERequest.mock.calls.length]).toEqual([false, what === "read" ? 2 : 0]);
    dom.window.close();
  });

  it.each([["behind it", "What is this? And that", "And that"], ["in it", "What was this?", "What was this?"]])("sends the message as it stood when Send was pressed (words written %s)", async (where, typed, left) => {
    const { window, document, registry, dom } = boot();
    const field = document.getElementById("questionInput"), read = Promise.withResolvers();
    const write = value => { field.value = value; field.dispatchEvent(new window.Event("input", { bubbles: true })); };
    let importing = true;
    window.App.attachments = { isImporting: () => importing, imported: () => read.promise };
    window.updateQuestionInputAccess = vi.fn(() => true);
    const said = [];
    let stands = "";
    window.App.composerNotice = { show(words) { said.push(words); stands = words; }, clear() { stands = ""; }, current: () => stands };
    write("What is this?");
    const sent = window.sendQuestion();
    await vi.waitFor(() => expect(window.App.sendWaits()).toBe(true));
    write(typed);
    importing = false;
    read.resolve(true);
    await sent;
    await new Promise(resolve => setTimeout(resolve));
    const goes = where === "behind it";
    expect([registry.visible()?.question, field.value]).toEqual([goes ? "What is this?" : undefined, left]);
    // What did not go says so.
    expect(said.some(words => words.startsWith("You changed the message"))).toBe(!goes);
    if (!goes) {
      await window.sendQuestion();
      expect([registry.visible()?.question, stands]).toEqual([left, ""]);
    }
    dom.window.close();
  });

  it("still goes when a picture is taken out while the others are being read", async () => {
    const { window, document, registry, dom } = boot();
    const field = document.getElementById("questionInput"), read = Promise.withResolvers();
    window.App.attachments = { isImporting: () => true, imported: () => read.promise };
    window.updateQuestionInputAccess = vi.fn(() => true);
    field.value = "Compare [Image 1] [Image 2] ";
    const sent = window.sendQuestion();
    await vi.waitFor(() => expect(window.App.sendWaits()).toBe(true));
    // As attachments.js unpoint() does it.
    const without = text => text.replace("[Image 2] ", "");
    window.App.repress(without);
    field.value = without(field.value);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    window.App.attachments.isImporting = () => false;
    read.resolve(true);
    await sent;
    expect(registry.visible()?.question).toBe("Compare [Image 1]");
    dom.window.close();
  });

  it("gives the words behind the message back when it does not go after all", async () => {
    const { window, document, registry, dom } = boot();
    const field = document.getElementById("questionInput"), read = Promise.withResolvers();
    window.App.attachments = { isImporting: () => true, imported: () => read.promise };
    window.updateQuestionInputAccess = vi.fn(() => false);
    field.value = "One";
    const sent = window.sendQuestion();
    await vi.waitFor(() => expect(window.App.sendWaits()).toBe(true));
    field.value = "One, two";
    read.resolve(true);
    await sent;
    expect([registry.visible()?.question, field.value]).toEqual([undefined, "One, two"]);
    dom.window.close();
  });

  it("keeps a partial answer readable and fails only when no model answered", async () => {
    const { window, document, registry, dom } = boot();
    window.streamSSERequest.mockImplementation(async url => ({
      ok: true, status: 200, streamed: true,
      data: url === "/ask_openai"
        ? { response: "Cut short", completion: "token_limit", sources: [] }
        : { response: "Half", completion: "interrupted", sources: [] },
    }));
    document.getElementById("questionInput").value = "Question";
    await window.sendQuestion();
    const run = registry.visible();
    expect(run.modelResults.OpenAI.status).toBe("complete");
    expect(run.modelResults.OpenAI.error).toBe("This answer stopped at the output limit; its end is missing.");
    expect(run.modelResults.Gemini.status).toBe("incomplete");
    expect(run.modelResults.Gemini.error).toBe("This answer was interrupted and is incomplete.");
    expect(run.status).toBe("succeeded");
    // Only a complete answer is saved as finished.
    expect(window.saveBookmark).not.toHaveBeenCalled();

    window.streamSSERequest.mockImplementation(async () => ({ ok: false, status: 502, data: {} }));
    document.getElementById("questionInput").value = "Another";
    await window.sendQuestion();
    expect(registry.visible().status).toBe("failed");
    expect(registry.visible().error.message).toBe("All selected model requests failed.");
    dom.window.close();
  });

  it("releases the same reservation if Stop reaches the server before preparation", async () => {
    const { window, document, registry, dom } = boot();
    const prepare = Promise.withResolvers();
    window.refreshUsageData = vi.fn(async () => true);
    window.fetch.mockReturnValueOnce(prepare.promise).mockResolvedValueOnce({ status: 404 });
    document.getElementById("questionInput").value = "Compare these";
    const sending = window.sendQuestion();
    await vi.waitFor(() => expect(window.fetch).toHaveBeenCalledTimes(1));
    registry.cancel(registry.visible().runId, "user");
    prepare.resolve({ ok: true, json: async () => ({ usage_run_status: "consumed" }) });
    await sending;
    await vi.waitFor(() => expect(window.refreshUsageData).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/prepare", "/usage/run/release", "/usage/run/release"]);
    expect(new Set(window.fetch.mock.calls.map(([, init]) => JSON.parse(init.body).usage_run_key)).size).toBe(1);
    expect(window.streamSSERequest).not.toHaveBeenCalled();
    expect(document.getElementById("questionInput").value).toBe("Compare these");
    dom.window.close();
  });

  it.each(["refused", "stopped"])("closes a partially used reservation and refreshes the account when %s", async reason => {
    const { window, document, registry, dom } = boot();
    window.refreshUsageData = vi.fn(async () => true);
    window.App.tokenBudget = { markStale: vi.fn() };
    window.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ usage_run_status: "consumed" }) });
    const slow = Promise.withResolvers();
    window.streamSSERequest.mockImplementationOnce(async () => reason === "refused"
      ? { ok: false, status: 429, data: {} } : slow.promise);
    document.getElementById("questionInput").value = "Two opinions";
    const sending = window.sendQuestion();
    if (reason === "stopped") {
      await vi.waitFor(() => expect(window.streamSSERequest).toHaveBeenCalledTimes(2));
      registry.cancel(registry.visible().runId, "user");
      slow.resolve({ ok: true, data: { response: "Late", usage_run_status: "consumed" } });
    }
    await sending;
    await vi.waitFor(() => expect(window.refreshUsageData).toHaveBeenCalledTimes(1));
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/prepare", "/usage/run/release"]);
    expect(JSON.parse(window.fetch.mock.calls[1][1].body).usage_run_key).toBe(JSON.parse(window.fetch.mock.calls[0][1].body).usage_run_key);
    expect(window.App.tokenBudget.markStale).toHaveBeenCalled();
    dom.window.close();
  });

  it("stops at the consent refusal of /prepare: no model is asked, the question returns, the next Send asks", async () => {
    const { window, document, registry, dom } = boot();
    window.App.aiConsent = { ensure: vi.fn(async () => true), refused: vi.fn(() => true) };
    window.App.userError = vi.fn((data, { fallback } = {}) => data?.detail?.error || fallback);
    const refusal = { detail: { error: "Agree to sending your questions to the AI providers first.",
      code: "ai_consent_required" } };
    window.fetch.mockImplementation(async url => ({
      ok: url !== "/prepare", status: url === "/prepare" ? 403 : 200,
      json: async () => (url === "/prepare" ? refusal : {}),
    }));
    document.getElementById("questionInput").value = "Which is right?";
    await window.sendQuestion();

    expect(window.streamSSERequest).not.toHaveBeenCalled();
    expect(window.App.aiConsent.refused).toHaveBeenCalledWith(expect.objectContaining({ code: "ai_consent_required" }));
    expect(registry.visible().status).toBe("failed");
    expect(registry.visible().error.message).toBe("Agree to sending your questions to the AI providers first.");
    expect(document.getElementById("questionInput").value).toBe("Which is right?");
    dom.window.close();
  });

  it("returns a refused comparison before the next draft without losing either message", async () => {
    const { window, document, registry, dom } = boot();
    const input = document.getElementById("questionInput");
    const prepare = Promise.withResolvers();
    window.fetch.mockReturnValueOnce(prepare.promise);
    input.value = "Compare these";
    const sending = window.sendQuestion();
    await vi.waitFor(() => expect(window.fetch).toHaveBeenCalled());
    input.value = "Another question";
    prepare.resolve({ ok: false, status: 429, json: async () => ({ detail: { error_code: "usage_limit" } }) });
    await sending;
    expect(registry.visible().status).toBe("failed");
    expect(window.streamSSERequest).not.toHaveBeenCalled();
    expect(input.value).toBe("Compare these\n\nAnother question");
    dom.window.close();
  });

  it.each(["refuse", "cancel", "send"])("keeps the original and the marks local when comparing pictures (%s)", async action => {
    const { window, document, registry, dom } = boot();
    const original = { name: "test.png", mime: "image/png", size: 3, data: "QUJD" };
    const flat = { ...original, data: "REVG" };
    const edited = { ...flat, markup: { original, marks: [{ x: 1, y: 1, text: "Here" }] } };
    window.pendingAttachments = [edited];
    window.getAttachmentsPayload = () => window.pendingAttachments.length ? [flat] : [];
    window.App.attachments = { detachForMessage() { window.pendingAttachments = []; return [flat]; } };
    const back = vi.fn(window.App.composerDrafts.giveBack);
    window.App.composerDrafts = { ...window.App.composerDrafts, giveBack: back };
    document.getElementById("questionInput").value = "Compare these";
    if (action !== "send") window.fetch.mockImplementationOnce(async () => {
      if (action === "cancel") registry.cancel(registry.visible().runId);
      return { ok: false, status: 403, json: async () => ({ detail: { error: "Refused", code: "ai_consent_required" } }) };
    });
    await window.sendQuestion();
    if (action === "send") {
      expect(back).not.toHaveBeenCalled();
      expect(window.streamSSERequest).toHaveBeenCalledTimes(2);
      for (const [, payload] of window.streamSSERequest.mock.calls) expect(payload.attachments).toEqual([flat]);
    } else {
      expect(window.streamSSERequest).not.toHaveBeenCalled();
      expect(back).toHaveBeenCalledTimes(1);
      expect(back.mock.calls[0][1].files).toEqual([edited]);
    }
    dom.window.close();
  });

  it("keeps files over the total limit in the composer instead of sending them to every model", async () => {
    const { window, document, dom } = boot();
    // base64 of `bytes` bytes, the way the composer holds a file.
    const file = (name, mime, bytes) => ({ name, mime, size: bytes, data: "A".repeat(4 * Math.ceil(bytes / 3)) });
    const MB = 1024 * 1024;
    let pending = [file("a.pdf", "application/pdf", 3.5 * MB), file("b.pdf", "application/pdf", 3.5 * MB)];
    window.getAttachmentsPayload = () => pending;
    document.getElementById("questionInput").value = "Compare these";
    await window.sendQuestion();

    expect(window.fetch).not.toHaveBeenCalled();
    expect(window.streamSSERequest).not.toHaveBeenCalled();
    expect(window.App.showPopup).toHaveBeenCalledWith(
      "The attachments are too large together. The limit is 6 MB per question.");
    expect(document.getElementById("questionInput").value).toBe("Compare these");

    // Compare sends one JSON body per provider, including prepared images.
    pending = Array.from({ length: 5 }, (_, i) => file(i + ".jpg", "image/jpeg", 1.4 * MB));
    const later = window.Date.now() + 1000;
    window.Date.now = () => later;
    await window.sendQuestion();
    expect(window.fetch).not.toHaveBeenCalled();
    expect(document.getElementById("questionInput").value).toBe("Compare these");
    pending = [file("a.pdf", "application/pdf", 5 * MB), file("photo.jpg", "image/jpeg", 0.9 * MB)];
    window.Date.now = () => later + 1000;
    await window.sendQuestion();
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/prepare"]);
    dom.window.close();
  });
});
