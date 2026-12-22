import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

/**
 * The side chat (side-chat.js): its own runs beside the registry's, what it
 * sends, how an answer that is handed over takes its review, and that it
 * closes with the chat it stands beside.
 */
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); };
const turnOf = (question, answer, more = {}) => ({ id: "t".repeat(32), question, consensus: answer, status: "completed",
  execution_mode: "agent", client_request_id: "r1", created_at: "2026-12-22T10:00:00Z", sources: [], ...more });

function boot({ side = null, plan = false } = {}) {
  const calls = [], streams = [], watches = [], toasts = [];
  let shown = { chatId: "main1", bookmarkId: "b1", executionMode: "agent" };
  const replies = {};
  const app = loadScripts(["static/js/side-chat.js"], {
    body: `<main id="appMain"></main><button id="sideChatButton" hidden></button>`,
    before(window) {
      window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      window.crypto.randomUUID ??= () => "0-1";
      window.fetch = vi.fn(async (url, options) => {
        const method = options.method || "GET", body = options.body ? JSON.parse(options.body) : null;
        calls.push([method, url, body]);
        const data = replies[`${method} ${url}`]?.(body) ?? (method === "GET" ? { side } : { chat_id: "side1" });
        return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) };
      });
      window.streamSSERequest = vi.fn((url, body, signal, handlers) => new Promise((resolve, reject) => {
        const stream = { body, signal, resolve, reject, emit: (type, data) => handlers[type].receive(data) };
        streams.push(stream);
        signal.addEventListener("abort", () => reject(Object.assign(new Error("Stopped"), { name: "AbortError" })));
      }));
      window.App = {
        t: (text, params) => String(text).replace(/\{(\w+)\}/g, (all, name) => params?.[name] ?? all),
        agentChat: { canUse: () => true, pick: () => ({ model_id: "m1", reasoning_effort: "high" }), receiveBudget: vi.fn() },
        runRegistry: { visible: () => null, getSelectedConversationIdentity: () => shown,
          getSelectedConversationBasis: () => ({ currentTurn: { agent_settings: { model_id: "m0" } } }) },
        connect: { chat: () => plan },
        withRequestDeadline: (operation, { signal } = {}) => operation(signal || new window.AbortController().signal, () => {}),
        agentLive: { sequence: () => ({ accept: () => true, last: 0 }), watch: options => {
          let end;
          const live = { options, responded() {}, bytes() {}, stop: vi.fn(), reconnect: vi.fn(), finished: new Promise(resolve => { end = resolve; }) };
          live.end = end;
          watches.push(live);
          return live;
        } },
        agentActivity: { receive: (events, event) => events.push(event), render: vi.fn(), dispose: vi.fn() },
        agentReview: { render: vi.fn() },
        answerCopy: { button: body => { if (!body._copyPill) { body._copyPill = body.ownerDocument.createElement("button"); body.after(body._copyPill); } },
          text: body => body.textContent },
        followup: { buildHistoryTurn: turn => {
          const document = window.document, node = document.createElement("article"), body = document.createElement("div");
          node.className = "thread-history-turn"; body.className = "thread-history-answer-body"; body.textContent = turn.consensus;
          node.append(turn.question, body);
          return { node };
        } },
        quote: { whole: vi.fn(), focusComposer: vi.fn(), format: { typedMarker: " Q:“", quoteOnlyPrefix: "Comment: “", close: "”" } },
        words: { reviewerSetting: () => "always" }, userSettings: { get: () => undefined }, enterSends: event => event.key === "Enter",
        toast: vi.fn(options => { toasts.push(options); }), trackAppEvent: vi.fn(),
      };
    },
  });
  const { window, document } = app;
  const change = () => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change"));
  change();
  const ask = async words => {
    document.querySelector(".side-chat-input").value = words;
    document.querySelector(".side-chat-form").dispatchEvent(new window.Event("submit", { cancelable: true }));
    await settle();
  };
  return { ...app, calls, streams, watches, toasts, replies, change, ask, show: next => { shown = next; change(); },
    open: async options => { const opened = window.App.sideChat.open(options); await settle(); return opened; } };
}

describe("side chat (side-chat.js)", () => {
  it("stands beside an Agent chat only", () => {
    const { document, show, window } = boot();
    const button = document.getElementById("sideChatButton");
    expect(button.hidden).toBe(false);
    show(null);
    expect(button.hidden).toBe(true);
    expect(window.App.sideChat.open()).toBe(false);
    show({ chatId: "c", bookmarkId: "b", executionMode: "consensus" });
    expect(button.hidden).toBe(true);
    // A chat of the user's own plan lives on their computer.
    expect(boot({ plan: true }).document.getElementById("sideChatButton").hidden).toBe(true);
  });

  it("creates its chat with the first question and draws the answer, then its review", async () => {
    const { window, document, calls, streams, ask, open } = boot();
    await open({ quote: "Two days" });
    expect(calls).toEqual([["GET", "/agent/chats/main1/side", null]]);
    await ask("Why?");
    expect(calls[1]).toEqual(["POST", "/agent/chats/main1/side", {}]);
    expect(streams[0].body).toMatchObject({ chat_id: "side1", question: "Why? Q:“Two days”", model_id: "m1", reasoning_effort: "high",
      file_ids: [], google_selection: null, recover_only: false });
    expect(document.querySelector(".side-chat-send").dataset.icon).toBe("stop");
    // Handed over: the field is free, the reviewers still work.
    streams[0].emit("handover", { turn: turnOf("Why?", "Because.", { status: "pending" }) });
    await settle();
    expect(document.querySelector(".thread-history-answer-body").textContent).toBe("Because.");
    expect(document.querySelector(".side-chat-send").dataset.icon).toBe("send");
    const body = document.querySelector(".thread-history-answer-body");
    streams[0].emit("review", { review: { status: "running" } });
    streams[0].resolve({ ok: true, status: 200, data: { turn: turnOf("Why?", "Because.", { agent_review: { status: "completed" } }) } });
    await settle();
    // The same words stay the same nodes.
    expect(document.querySelector(".thread-history-answer-body")).toBe(body);
    const [, review, evidence] = window.App.agentReview.render.mock.calls.at(-1);
    expect(review.status).toBe("completed");
    expect(evidence.ended).toBe(true);
    expect(document.querySelectorAll(".side-chat-take")).toHaveLength(1);
    document.querySelector(".side-chat-take").click();
    expect(window.App.quote.whole).toHaveBeenCalledWith("Because.", 5000);
    // The next question stays in the same chat.
    await ask("And?");
    expect(calls).toHaveLength(2);
    expect(streams[1].body.chat_id).toBe("side1");
  });

  it("follows the turn when the stream breaks, and says why an answer failed", async () => {
    const { document, streams, watches, ask, open } = boot();
    await open();
    await ask("One");
    streams[0].reject(Object.assign(new Error("cut"), { streamFailureKind: "stream_read_failed" }));
    await settle();
    expect(watches[0].reconnect).toHaveBeenCalled();
    watches[0].end({ ok: true, status: 200, data: { turn: turnOf("One", "Still here.") } });
    await settle();
    expect(document.querySelector(".thread-history-answer-body").textContent).toBe("Still here.");
    await ask("Two");
    streams[1].resolve({ ok: false, status: 429, data: { error: "The day’s allowance was used up." } });
    await settle();
    expect(document.querySelector(".side-chat-problem").textContent).toContain("The day’s allowance was used up.");
    // Asked again in the same place, not a second time below.
    document.querySelector(".side-chat-problem .side-chat-again").click();
    await settle();
    expect(streams[2].body.question).toBe("Two");
    expect(document.querySelectorAll(".thread-history-turn")).toHaveLength(2);
  });

  it("starts another when the server has deleted it", async () => {
    const { calls, streams, ask, open } = boot({ side: { chat_id: "old", turns: [turnOf("Before", "Earlier.")] } });
    await open();
    await ask("Next");
    expect(streams[0].body.chat_id).toBe("old");
    streams[0].resolve({ ok: false, status: 404, data: { error: "Chat not found" } });
    await settle();
    expect(calls.at(-1)).toEqual(["POST", "/agent/chats/main1/side", {}]);
    expect(streams[1].body).toMatchObject({ chat_id: "side1", question: "Next" });
  });

  it("stops at the server and frees the field", async () => {
    const { document, calls, streams, ask, open } = boot();
    await open();
    await ask("Long one");
    document.querySelector(".side-chat-form").dispatchEvent(new document.defaultView.Event("submit", { cancelable: true }));
    await settle();
    expect(calls.at(-1)[1]).toBe(`/agent/chats/side1/requests/${streams[0].body.client_request_id}/stop`);
    expect(streams[0].signal.aborted).toBe(true);
    expect(document.querySelector(".side-chat-problem").textContent).toContain("Stopped.");
    expect(document.querySelector(".side-chat-send").dataset.icon).toBe("send");
  });

  it("goes on with a question that was asked before a reload", async () => {
    const { document, watches, open, streams } = boot({ side: { chat_id: "side1", turns: [turnOf("Still asked", "", { status: "pending" })] } });
    await open();
    expect(streams).toHaveLength(0);
    expect(watches[0].options).toMatchObject({ chatId: "side1", requestId: "r1" });
    expect(document.querySelector(".side-chat-send").dataset.icon).toBe("stop");
    watches[0].end({ ok: true, status: 200, data: { turn: turnOf("Still asked", "Done.") } });
    await settle();
    expect(document.querySelector(".thread-history-answer-body").textContent).toBe("Done.");
  });

  it("closes with its chat, keeps what was typed and marks an answer that came meanwhile", async () => {
    const { window, document, streams, ask, open, show } = boot();
    await open();
    await ask("Slow");
    const field = document.querySelector(".side-chat-input");
    field.value = "half a sen";
    field.dispatchEvent(new window.Event("input"));
    show({ chatId: "main2", bookmarkId: "b2", executionMode: "agent" });
    expect(window.App.sideChat.isOpen()).toBe(false);
    streams[0].resolve({ ok: true, status: 200, data: { turn: turnOf("Slow", "At last.") } });
    await settle();
    const button = document.getElementById("sideChatButton");
    expect(button.classList.contains("has-news")).toBe(false);
    await open();
    expect(field.value).toBe("");
    show({ chatId: "main1", bookmarkId: "b1", executionMode: "agent" });
    expect(button.classList.contains("has-news")).toBe(true);
    await open();
    expect(field.value).toBe("half a sen");
    expect(button.classList.contains("has-news")).toBe(false);
    expect(document.querySelector(".thread-history-answer-body").textContent).toBe("At last.");
  });

  it("starts over with a way back, and deletes the old one only then", async () => {
    const { document, calls, toasts, open } = boot({ side: { chat_id: "old", turns: [turnOf("Before", "Earlier.")] } });
    await open();
    const over = document.querySelector(".side-chat-tool[aria-label='Start over']");
    over.click();
    expect(document.querySelectorAll(".thread-history-turn")).toHaveLength(0);
    toasts[0].action.onAction();
    expect(document.querySelectorAll(".thread-history-turn")).toHaveLength(1);
    toasts[0].onExpire();
    expect(calls).toHaveLength(1);
    over.click();
    toasts[1].onExpire();
    await settle();
    expect(calls[1]).toEqual(["POST", "/agent/chats/main1/side", { fresh: true }]);
  });

  it("forgets everything with the account", async () => {
    const { window, document, streams, ask, open } = boot();
    await open();
    await ask("Mine");
    window.auth.currentUser = { uid: "u2", getIdToken: async () => "other" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state"));
    expect(streams[0].signal.aborted).toBe(true);
    expect(document.getElementById("sideChat").hidden).toBe(true);
    await open();
    expect(document.querySelectorAll(".thread-history-turn")).toHaveLength(0);
  });
});
