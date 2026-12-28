import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

/**
 * Stop at an Agent message that reached the server (agent-chat.js
 * keepStoppedChat): the server saves it as a turn of its chat, with the
 * chat's sidebar entry. The page keeps that chat, as a reload shows it.
 */

const BODY = `<textarea id="questionInput"></textarea><div id="threadHistory"></div><div id="bookmarksContainer"></div>
  <div id="threadAsk" hidden><div class="thread-ask-text" id="threadAskText"></div></div>
  <input id="compareOpenAI" type="checkbox" checked><select id="compareOpenAIModel"><option value="gpt-5.4-mini">OpenAI</option></select>
  <div id="agentModelControls"><div class="select-wrapper agent-model-picker"><select id="agentModelDropdown"></select></div>
  <div class="select-wrapper agent-effort-control"><select id="agentReasoningEffort"></select></div><button id="agentModelsRetry" hidden></button></div>
  <section id="agentAnswer" hidden>
  <div id="agentAnswerActivity"></div><div id="agentAnswerBody"></div><p id="agentAnswerError" hidden></p><div id="agentAnswerErrorActions" hidden></div><button id="agentRecover" hidden></button></section>`;
const CATALOG = { default_model_id: "deepseek/deepseek-v4.1-flash", models: [
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", reasoning_efforts: ["default"], reasoning_available: false }] };
const CHAT = "a".repeat(32);
const TURN = "b".repeat(32);

function boot(catalog = CATALOG) {
  const app = loadScripts(["static/js/user-settings.js", "static/js/run-mode.js", "static/js/run-registry.js", "static/js/dictated-text.js", "static/js/composer-drafts.js", "static/js/token-budget.js",
    "static/js/model-picker.js", "static/js/request-deadline.js", "static/js/agent-activity.js", "static/js/agent-chat.js",
    "static/js/run-view.js"], {
    body: BODY,
    before(window) {
      window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      window.auth = { currentUser: { uid: "owner", getIdToken: async () => "verified" } };
      window.App = {
        agentAccess: { uid: "owner", allowed: true }, showPopup: vi.fn(), trackAppEvent: vi.fn(),
        followup: { renderStoredTurns: vi.fn(), turnKey: turn => String(turn?.id || "") },
        modelPrefs: [{ provider: "openai", checkId: "compareOpenAI", selectId: "compareOpenAIModel" }],
        getModelOptionLabel: option => option?.textContent || "",
        // As firebase.js: the run's row becomes the chat's saved row in place.
        bookmarkUi: { settleStopped: vi.fn((_meta, runId) => {
          window.document.querySelector(`.bookmark.run-entry[data-run-id="${runId}"]`)?.classList.remove("run-entry");
        }) },
      };
      window.injectMarkdown = (el, markdown) => { el.textContent = markdown; };
      window.fetch = vi.fn(async (url, init) => {
        const target = String(url);
        if (target.startsWith("/agent/models")) return { ok: true, status: 200, json: async () => structuredClone(catalog) };
        if (target.endsWith("/stop")) return { ok: true, status: 200, json: async () => ({ status: "stopping" }) };
        return { ok: true, status: 200, json: async () => ({ chat: { id: CHAT } }) };
      });
      // A run that works until it is stopped.
      window.streamSSERequest = vi.fn((_url, _payload, signal, handlers) => new Promise((_resolve, reject) => {
        handlers.accepted?.receive?.({ chat_id: CHAT, turn_id: TURN }, "1");
        handlers.delta?.append?.("Half an ans");
        signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
      }));
      window.acceptPersistedConsensusBookmark = vi.fn();
    },
  });
  app.document.dispatchEvent(new app.window.Event("DOMContentLoaded"));
  return app;
}

async function selectAgent(window) {
  window.App.runMode.set("agent");
  await vi.waitFor(() => expect(window.document.getElementById("agentModelDropdown").disabled).toBe(false));
}

describe("a stopped message", () => {
  async function stopFirst(window, document) {
    await selectAgent(window);
    document.getElementById("questionInput").value = "Gemini Neon please: a pelican";
    const first = window.App.agentChat.send();
    await vi.waitFor(() => expect(window.App.runRegistry.visible()?.metadata.agentTurnId).toBe(TURN));
    const stopped = window.App.runRegistry.visible();
    window.App.runRegistry.cancel(stopped.runId, "user");
    await first;
    return stopped;
  }

  // Stop, the pencil, a changed model name, Send: one chat, not a second
  // one beside the stopped one in the sidebar.
  it("stays in its chat: the next message continues it, with the stopped one above it", async () => {
    const { window, document, dom } = boot();
    const stopped = await stopFirst(window, document);
    document.getElementById("questionInput").value = "Qwen4 please: a pelican";
    const second = window.App.agentChat.send();
    await vi.waitFor(() => expect(window.streamSSERequest).toHaveBeenCalledTimes(2));
    const created = window.fetch.mock.calls.filter(([url, init]) => String(url) === "/chats" && init?.method === "POST");
    expect(created).toHaveLength(1);
    const body = window.streamSSERequest.mock.calls[1][1];
    expect(body.chat_id).toBe(CHAT);
    expect(body.bookmark_id).toBe(stopped.bookmark.id);
    const next = window.App.runRegistry.visible();
    expect(next.historyTurns.map(turn => [turn.id, turn.question, turn.consensus, turn.status, turn.error_code]))
      .toEqual([[TURN, "Gemini Neon please: a pelican", "Half an ans", "failed", "cancelled"]]);
    window.App.runRegistry.cancel(next.runId, "user");
    await second;
    dom.window.close();
  });

  // "Check saved answer" stood here until a reload, then "Retry".
  it("can be sent again at once, as after a reload", async () => {
    const { window, document, dom } = boot();
    await stopFirst(window, document);
    expect(document.getElementById("agentRecover").hidden).toBe(true);
    const actions = [...document.querySelectorAll("#agentAnswerErrorActions button")];
    expect(actions.map(button => button.textContent)).toEqual(["Retry"]);
    actions[0].click();
    await vi.waitFor(() => expect(window.streamSSERequest).toHaveBeenCalledTimes(2));
    const body = window.streamSSERequest.mock.calls[1][1];
    expect([body.question, body.chat_id, body.recover_only ?? false]).toEqual(["Gemini Neon please: a pelican", CHAT, false]);
    const next = window.App.runRegistry.visible();
    expect(next.historyTurns.map(turn => turn.id)).toEqual([TURN]);
    window.App.runRegistry.cancel(next.runId, "user");
    await new Promise(resolve => setTimeout(resolve, 20));
    dom.window.close();
  });

  // Stopped before anything came of it, the server gives its place to the
  // message asked again (chat_store.replaceable): so does the page.
  it("is replaced when nothing had come of it", async () => {
    const { window, document, dom } = boot();
    window.streamSSERequest = vi.fn((_url, _payload, signal, handlers) => new Promise((_resolve, reject) => {
      handlers.accepted?.receive?.({ chat_id: CHAT, turn_id: TURN }, "1");
      signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
    }));
    await stopFirst(window, document);
    document.querySelector("#agentAnswerErrorActions button").click();
    await vi.waitFor(() => expect(window.streamSSERequest).toHaveBeenCalledTimes(2));
    expect(window.streamSSERequest.mock.calls[1][1]).toMatchObject({ chat_id: CHAT, replaces: TURN });
    const next = window.App.runRegistry.visible();
    expect(next.historyTurns).toEqual([]);
    window.App.runRegistry.cancel(next.runId, "user");
    await new Promise(resolve => setTimeout(resolve, 20));
    dom.window.close();
  });

  it("becomes its chat's saved row at once, which has the menu to delete it", async () => {
    const { window, document, dom } = boot();
    await selectAgent(window);
    document.getElementById("questionInput").value = "Gemini Neon please: a pelican";
    const first = window.App.agentChat.send();
    await vi.waitFor(() => expect(window.App.runRegistry.visible()?.metadata.agentTurnId).toBe(TURN));
    const stopped = window.App.runRegistry.visible();
    expect(document.querySelector(`.bookmark.run-entry[data-run-id="${stopped.runId}"]`)).not.toBeNull();
    window.App.runRegistry.cancel(stopped.runId, "user");
    await first;
    expect(window.App.bookmarkUi.settleStopped).toHaveBeenCalledTimes(1);
    expect(window.App.bookmarkUi.settleStopped).toHaveBeenCalledWith(
      expect.objectContaining({ id: stopped.bookmark.id, title: "Gemini Neon please: a pelican", mode: "Agent" }), stopped.runId);
    // The run's end does not bring its run row back.
    window.App.runRegistry.update(stopped.runId, () => {});
    expect(document.querySelectorAll(`.bookmark[data-id="${stopped.bookmark.id}"]`)).toHaveLength(1);
    expect(document.querySelector(".bookmark.run-entry")).toBeNull();
    dom.window.close();
  });

  // Opened again from its row, it is the same chat.
  it("is continued from again when its run is shown again", async () => {
    const { window, document, dom } = boot();
    const stopped = await stopFirst(window, document);
    window.App.runRegistry.clearVisible();
    expect(window.App.runRegistry.getSelectedConversationBasis()).toBeNull();
    window.App.runRegistry.show(stopped.runId);
    expect(window.App.runRegistry.getSelectedConversationBasis()).toMatchObject({ chatId: CHAT, bookmarkId: stopped.bookmark.id });
    dom.window.close();
  });

  // A stop before the message reached the server leaves no turn: the
  // message goes back into the box, and the chat stays a new one.
  it("keeps nothing when it never reached the server", async () => {
    const { window, document, dom } = boot();
    await selectAgent(window);
    let release;
    window.auth.currentUser.getIdToken = () => new Promise(resolve => { release = resolve; });
    document.getElementById("questionInput").value = "Gemini Neon please: a pelican";
    const first = window.App.agentChat.send();
    await vi.waitFor(() => expect(release).toBeDefined());
    const stopped = window.App.runRegistry.visible();
    window.App.runRegistry.cancel(stopped.runId, "user");
    release("verified");
    await first;
    expect(window.App.bookmarkUi.settleStopped).not.toHaveBeenCalled();
    expect(window.App.runRegistry.getSelectedConversationBasis()).toBeNull();
    expect(document.getElementById("questionInput").value).toBe("Gemini Neon please: a pelican");
    dom.window.close();
  });
});

/**
 * A follow-up that ends without an answer, by Stop or by a failure, once its
 * review has begun: the chat it belongs to goes on.
 */
describe("a follow-up that ended after its review began", () => {
  const BASIS = { chatId: CHAT, turnId: "c".repeat(32), bookmarkId: "b_agent_1", executionMode: "agent", question: "First",
    consensus: "An answer.", currentTurn: { id: "c".repeat(32), question: "First", consensus: "An answer.", status: "completed" } };

  async function followUp(window, document, { temporary = false, end }) {
    window.streamSSERequest = vi.fn((_url, _payload, signal, handlers) => new Promise((resolve, reject) => {
      handlers.accepted?.receive?.({ chat_id: CHAT, turn_id: TURN }, "1");
      handlers.review?.receive?.({ review: { status: "running", audit: { reviewers: [] } } });
      if (window.streamSSERequest.mock.calls.length === 1 && end === "fail") reject(new Error("The provider failed"));
      signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
    }));
    await selectAgent(window);
    window.App.runRegistry.showSavedView({ bookmarkId: BASIS.bookmarkId }, { ...BASIS, temporary });
    document.getElementById("questionInput").value = "Second";
    const second = window.App.agentChat.send();
    await vi.waitFor(() => expect(window.App.runRegistry.visible()?.metadata.agentReview).toBeTruthy());
    const run = window.App.runRegistry.visible();
    if (end === "stop") window.App.runRegistry.cancel(run.runId, "user");
    await second;
    return run;
  }

  async function next(window, document) {
    document.getElementById("questionInput").value = "Third";
    const third = window.App.agentChat.send();
    await vi.waitFor(() => expect(window.streamSSERequest).toHaveBeenCalledTimes(2));
    const body = window.streamSSERequest.mock.calls[1][1];
    window.App.runRegistry.cancel(window.App.runRegistry.visible().runId, "user");
    await third;
    return body;
  }

  it("goes on in its chat after a failure", async () => {
    const { window, document, dom } = boot();
    await followUp(window, document, { end: "fail" });
    expect((await next(window, document)).chat_id).toBe(CHAT);
    expect(window.fetch.mock.calls.filter(([url, init]) => String(url) === "/chats" && init?.method === "POST")).toHaveLength(0);
    dom.window.close();
  });

  it("goes on in its temporary chat after Stop", async () => {
    const { window, document, dom } = boot();
    const start = vi.fn(() => "another");
    window.App.temporaryChat = { token: chatId => chatId === CHAT ? "own" : "", armed: () => false,
      unanswered: () => window.App.runRegistry.visible()?.metadata.temporaryToken === "own", start, adopt: () => true, leave: vi.fn() };
    await followUp(window, document, { temporary: true, end: "stop" });
    expect((await next(window, document)).chat_id).toBe(CHAT);
    expect(start).not.toHaveBeenCalled();
    dom.window.close();
  });
});

/**
 * A response that broke off with work behind it (agent_failure.resumable,
 * agent_resume.py): the next message goes on from there, once.
 */
describe("a response that broke off after its work began", () => {
  const FAILURE = { code: "run_interrupted", error: "The server restarted during this response.", resumable: true };
  const turn = failure => ({ id: TURN, question: "Build it", consensus: "", status: "failed", agent_failure: failure });
  const show = (window, failure) => window.App.runRegistry.showSavedView({ bookmarkId: "b_agent_1" }, { chatId: CHAT, turnId: TURN,
    bookmarkId: "b_agent_1", executionMode: "agent", question: "Build it", consensus: "", currentTurn: turn(failure) });
  const actions = document => [...document.querySelectorAll("#agentAnswerErrorActions button")].map(button => button.textContent);

  function bootWithActions(catalog) {
    const app = boot(catalog);
    app.document.getElementById("agentAnswerError").insertAdjacentHTML("afterend", '<div id="agentAnswerErrorActions" hidden></div>');
    return app;
  }

  it("offers Continue, which names the response it goes on from", async () => {
    const { window, document, dom } = bootWithActions();
    await selectAgent(window);
    show(window, FAILURE);
    await vi.waitFor(() => expect(actions(document)).toEqual(["Continue"]));
    document.querySelector("#agentAnswerErrorActions button").click();
    await vi.waitFor(() => expect(window.streamSSERequest).toHaveBeenCalledTimes(1));
    const body = window.streamSSERequest.mock.calls[0][1];
    expect(body).toMatchObject({ chat_id: CHAT, question: "Continue.", resume_turn_id: TURN, recover_only: false });
    expect(body).not.toHaveProperty("resume");
    window.App.runRegistry.cancel(window.App.runRegistry.visible().runId, "user");
    // The send ends after the run does.
    await new Promise(resolve => setTimeout(resolve, 50));
    dom.window.close();
  });

  // The provider was busy in the middle of the work: another model takes it
  // over from where it stood, never from the start.
  it.each(["provider_rate_limited", "provider_unavailable", "provider_rejected"])("goes on with another model after %s", async code => {
    const second = { id: "gpt-4o", label: "GPT-4o", reasoning_efforts: ["default"], reasoning_available: false };
    const { window, document, dom } = bootWithActions({ ...CATALOG, fallback_model_id: second.id, models: [...CATALOG.models, second] });
    await selectAgent(window);
    show(window, { code, error: "Busy.", resumable: true });
    const other = () => [...document.querySelectorAll("#agentAnswerErrorActions button")].find(button => button.dataset.action.startsWith("send-with:"));
    await vi.waitFor(() => expect(other()?.textContent).toBe("Continue with GPT-4o"));
    expect(actions(document)).toHaveLength(code === "provider_rejected" ? 1 : 2);
    other().click();
    await vi.waitFor(() => expect(window.streamSSERequest).toHaveBeenCalledTimes(1));
    const body = window.streamSSERequest.mock.calls[0][1];
    expect(body).toMatchObject({ question: "Continue.", resume_turn_id: TURN, model_id: second.id });
    expect(body).not.toHaveProperty("replaces");
    window.App.runRegistry.cancel(window.App.runRegistry.visible().runId, "user");
    await new Promise(resolve => setTimeout(resolve, 50));
    dom.window.close();
  });

  it("offers the same message again where nothing was done yet", async () => {
    const { window, document, dom } = bootWithActions();
    await selectAgent(window);
    show(window, { ...FAILURE, resumable: undefined });
    await vi.waitFor(() => expect(actions(document)).toEqual(["Retry"]));
    dom.window.close();
  });

  it("offers nothing once the response has gone on elsewhere", async () => {
    const { window, document, dom } = bootWithActions();
    await selectAgent(window);
    show(window, FAILURE);
    await vi.waitFor(() => expect(actions(document)).toEqual(["Continue"]));
    window.streamSSERequest = vi.fn(async () => ({ ok: false, status: 409, streamed: false,
      data: { code: "not_resumable", error: "This answer has gone on already. Open the chat again to see it.", recoverable: false } }));
    document.querySelector("#agentAnswerErrorActions button").click();
    await vi.waitFor(() => expect(document.getElementById("agentAnswerError").textContent).toContain("gone on already"));
    expect(actions(document)).toEqual([]);
    dom.window.close();
  });
});
