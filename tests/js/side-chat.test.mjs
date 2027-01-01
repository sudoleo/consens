import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

/**
 * The side chat (side-chat.js): its own runs beside the registry's, what it
 * sends, how an answer that is handed over takes its review, and that it
 * closes with the chat it stands beside.
 */
// A hash comes from another thread, on a busy machine later than any number of turns of this one.
const hashing = new Set();
const subtle = { digest: (...given) => {
  const work = crypto.subtle.digest(...given);
  hashing.add(work);
  return work.finally(() => hashing.delete(work));
} };
const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
    if (hashing.size) { await Promise.allSettled(hashing); i = 0; }
  }
};
const turnOf = (question, answer, more = {}) => ({ id: "t".repeat(32), question, consensus: answer, status: "completed",
  execution_mode: "agent", client_request_id: "r1", created_at: "2026-12-22T10:00:00Z", sources: [], ...more });

// `plan`: the chat lives on the user's computer; `knows`: its program answers beside it; `signs`: only signed messages.
function boot({ side = null, plan = false, knows = true, signs = false, ready = true, pick = { model_id: "m1", reasoning_effort: "high" } } = {}) {
  const calls = [], streams = [], watches = [], toasts = [], listeners = [];
  let shown = { chatId: "main1", bookmarkId: "b1", executionMode: "agent" };
  const replies = {};
  const app = loadScripts(["static/js/side-button.js", "static/js/side-chat.js"], {
    body: `<main id="appMain"></main><button id="sideChatButton" hidden></button>`,
    before(window) {
      window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      window.TextEncoder = TextEncoder;
      Object.defineProperty(window.crypto, "subtle", { value: subtle });
      window.fetch = vi.fn(async (url, options) => {
        const method = options.method || "GET", body = options.body ? JSON.parse(options.body) : null;
        calls.push([method, url, body]);
        const data = replies[`${method} ${url}`]?.(body) ?? (method === "GET" ? { side } : { chat_id: "side1" });
        return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(await data) };
      });
      window.streamSSERequest = vi.fn((url, body, signal, handlers) => new Promise((resolve, reject) => {
        const stream = { body, signal, resolve, reject, emit: (type, data) => handlers[type].receive(data) };
        streams.push(stream);
        signal.addEventListener("abort", () => reject(Object.assign(new Error("Stopped"), { name: "AbortError" })));
      }));
      window.App = {
        t: (text, params) => String(text).replace(/\{(\w+)\}/g, (all, name) => params?.[name] ?? all),
        agentChat: { canUse: () => true, pick: () => pick, receiveBudget: vi.fn(), modelLabel: id => ({ m0: "Muse", m1: "Opus 5.6", m2: "Sonnet" })[id] || null },
        runRegistry: { visible: () => null, getSelectedConversationIdentity: () => shown,
          getSelectedConversationBasis: () => ({ currentTurn: { agent_settings: { model_id: "m0" } } }) },
        connect: { chat: () => (plan ? { device: "mac" } : null), knows: () => knows, signs: () => signs, aside: vi.fn(),
          fetch: (...request) => (plan ? window.fetch(...request) : null), subscribe: listener => { listeners.push(listener); } },
        connectAccess: { ready: vi.fn(async () => ready), unproven: () => "" },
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
  return { ...app, calls, streams, watches, toasts, replies, change, ask, choose: next => { pick = next; app.window.App.sideChat.model(); }, told: () => listeners.forEach(listener => listener()), learn: value => { knows = value; }, show: next => { shown = next; change(); },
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
  });

  it("stands beside a chat on the user's computer once its program can answer there", () => {
    const { document, learn, told } = boot({ plan: true, knows: false });
    const button = document.getElementById("sideChatButton");
    expect(button.hidden).toBe(true);
    learn(true);
    told();
    expect(button.hidden).toBe(false);
  });

  it("asks the plan on that computer, and nobody at consens reads or checks it", async () => {
    const { window, calls, streams, ask, open } = boot({ plan: true, pick: { model_id: "plan:claude:m1", device_id: "mac", reasoning_effort: "low" } });
    window.App.connect.signIn = () => "1".repeat(24);
    await open();
    await ask("Why?");
    expect(calls).toEqual([["GET", "/agent/chats/main1/side", null], ["POST", "/agent/chats/main1/side", {}]]);
    expect(window.App.connect.aside).toHaveBeenCalledWith("main1", "side1");
    expect(Object.keys(streams[0].body).sort()).toEqual(["chat_id", "client_request_id", "model_id", "question", "reasoning_effort", "recover_only", "sign_in", "timezone"]);
    expect(streams[0].body).toMatchObject({ chat_id: "side1", model_id: "plan:claude:m1", reasoning_effort: "low", sign_in: "1".repeat(24) });
    expect(window.App.connectAccess.ready).not.toHaveBeenCalled();
  });

  it("goes on with the chat's own model when the pick lives elsewhere", async () => {
    const { streams, ask, open } = boot({ plan: true });
    await open();
    await ask("Why?");
    expect(streams[0].body.model_id).toBe("m0");
  });

  it("names the model that answers, and the picked one again after it", async () => {
    const { document, streams, ask, choose, open } = boot();
    await open();
    const name = () => document.querySelector(".side-chat-model").textContent;
    expect(name()).toBe("Opus 5.6");
    await ask("Why?");
    choose({ model_id: "m2" });
    expect(name()).toBe("Opus 5.6");
    streams[0].emit("handover", { turn: turnOf("Why?", "Because.") });
    await settle();
    expect(name()).toBe("Sonnet");
    choose({ model_id: "unknown" });
    expect(name()).toBe("");
  });

  it("shows the mark of the plan that answers", async () => {
    const { window, document, open } = boot({ plan: true, pick: { model_id: "m1", device_id: "mac" } });
    Object.assign(window.App, { modelPrefs: [{ provider: "Anthropic" }], createModelMark: family => Object.assign(document.createElement("img"), { alt: family }) });
    Object.assign(window.App.connect, { entry: () => ({ plan: "claude" }), PROVIDERS: { claude: { family: "Anthropic" } } });
    await open();
    expect(document.querySelector(".side-chat-model img").alt).toBe("Anthropic");
  });

  it.each([[true, 1], [false, 0]])("sends beside a chat that takes only signed messages when this browser is allowed there (%s)", async (ready, sent) => {
    const { document, streams, ask, open } = boot({ plan: true, signs: true, ready });
    await open();
    await ask("Why?");
    expect(streams).toHaveLength(sent);
    if (!sent) expect(document.querySelector(".side-chat-problem").textContent).toContain("Stopped.");
  });

  it("hands over to the first words once and keeps a step delivered in a text frame", async () => {
    const { window, document, streams, ask, open } = boot();
    await open();
    await ask("Why?");
    const { emit } = streams[0];
    const frames = [];
    window.requestAnimationFrame = fn => frames.push(fn);
    const activity = window.App.agentActivity;
    activity.render.mockClear();
    activity.wrote = vi.fn();
    const body = document.querySelector(".thread-history-answer-body");
    emit("delta", { text: "First" });
    emit("delta", { text: " word." });
    expect(frames).toHaveLength(1);
    frames.shift()();
    expect(activity.render).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      answerText: "First word.", streamBody: body,
    }));
    emit("delta", { text: " More." });
    frames.shift()();
    expect(activity.wrote).toHaveBeenCalledWith(expect.anything(), "First word. More.");
    expect(activity.render).toHaveBeenCalledTimes(1);
    emit("delta", { text: " Last." });
    emit("activity", { id: "p", kind: "progress", text: "Reading." });
    frames.shift()();
    expect(activity.render).toHaveBeenCalledTimes(2);
    expect(activity.render.mock.calls.at(-1)[1].events[0].id).toBe("p");
    expect(body.textContent).toBe("First word. More. Last.");
    emit("reset", { text: "" });
    frames.shift()();
    expect(activity.render.mock.calls.at(-1)[1].responding).toBe(false);
    expect(body.textContent).toBe("");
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

  it.each([false, undefined])("never forwards a question to another tab's replacement after 404 (created: %s)", async created => {
    const { replies, streams, ask, open, document } = boot({ side: { chat_id: "old", turns: [turnOf("Before", "Earlier.")] } });
    replies["POST /agent/chats/main1/side"] = () => ({ chat_id: "other", created });
    await open();
    await ask("Next");
    streams[0].resolve({ ok: false, status: 404, data: { error: "Chat not found" } });
    await settle();
    expect(streams).toHaveLength(1);
    expect(document.querySelector(".side-chat-problem").textContent).toContain("Open it again");
    document.querySelector(".side-chat-problem .side-chat-again").click();
    await settle();
    expect(streams[1].body.chat_id).toBe("old");
  });

  it("keeps the side conversation in its original chat just like a reload", async () => {
    const { window, document, open, ask, streams } = boot({ side: { chat_id: "old", turns: [turnOf("Before", "Earlier.")] } });
    window.App.chatBranch = { start: vi.fn(async () => window.App.sideChat.close()) };
    await open();
    document.querySelector('[aria-label="Keep as its own chat"]').click();
    await settle();
    expect(window.App.chatBranch.start).toHaveBeenCalledWith({ chatId: "old", kept: true });
    await open();
    expect(document.querySelector(".side-chat-list").textContent).toContain("Earlier.");
    await ask("Next");
    expect(streams[0].body.chat_id).toBe("old");
  });

  it("starts another when the server has deleted it", async () => {
    const { document, replies, calls, streams, ask, open } = boot({ side: { chat_id: "old", turns: [turnOf("Before", "Earlier.")] } });
    replies["POST /agent/chats/main1/side"] = () => ({ chat_id: "side1", created: true });
    await open();
    await ask("Next");
    expect(streams[0].body.chat_id).toBe("old");
    streams[0].resolve({ ok: false, status: 404, data: { error: "Chat not found" } });
    await settle();
    expect(calls.at(-1)).toEqual(["POST", "/agent/chats/main1/side", {}]);
    expect(streams[1].body).toMatchObject({ chat_id: "side1", question: "Next" });
    expect(document.querySelector(".side-chat-list").textContent).not.toContain("Earlier.");
    expect(document.querySelector(".side-chat-list").textContent).toContain("Next");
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
    expect(calls[1]).toEqual(["POST", "/agent/chats/main1/side", { fresh: true, replaces: "old" }]);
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

it("disposes the clock when a running view leaves, without stopping the answer", async () => {
  const { window, document, ask, open, streams } = boot();
  await open();
  await ask("Slow");
  const host = document.querySelector(".agent-answer-activity");
  window.App.sideChat.close();
  expect(window.App.agentActivity.dispose).toHaveBeenCalledWith(host);
  expect(streams[0].signal.aborted).toBe(false);
  await open();
  expect(document.querySelector(".agent-answer-activity")).not.toBe(host);
});

it("does not recover a previous account's pending turn after a delayed load", async () => {
  const { window, replies, open, watches, document } = boot();
  let resolve;
  replies["GET /agent/chats/main1/side"] = () => new Promise(done => { resolve = done; });
  await open({ quote: "Private quote" });
  document.querySelector(".side-chat-input").value = "Private draft";
  window.auth.currentUser = { uid: "u2", getIdToken: async () => "other" };
  window.dispatchEvent(new window.CustomEvent("consensio:auth-state"));
  resolve({ side: { chat_id: "old", turns: [turnOf("Mine", "", { status: "pending" })] } });
  await settle();
  expect(watches).toHaveLength(0);
  expect(document.querySelector(".side-chat-input").value).toBe("");
  expect(document.querySelector(".side-chat-quote-text").textContent).toBe("");
});

it("uses the original request identity for recovery after a reload", async () => {
  const settings = { selection: { model_id: "m2", reasoning_effort: "high" }, comparison_selection: {}, google_data_consent: true };
  const { window, open, watches } = boot({ side: { chat_id: "s", turns: [turnOf("Why?", "", {
    status: "pending", agent_settings: settings })] } });
  await open();
  window.streamSSERequest.mockResolvedValueOnce({ data: { turn: turnOf("Why?", "Here") } });
  await watches[0].options.recover();
  expect(window.streamSSERequest.mock.calls[0][1]).toMatchObject({ ...settings.selection, comparison_models: {},
    google_data_consent: true, recover_only: true, client_request_id: "r1" });
});

it("keeps the original chat's model and consent while creating the side chat", async () => {
  const { window, open, ask, replies, streams, show } = boot();
  let resolve;
  replies["POST /agent/chats/main1/side"] = () => new Promise(done => { resolve = done; });
  await open();
  await ask("Why?");
  show({ chatId: "main2", executionMode: "agent" });
  window.App.agentChat.pick = () => ({ model_id: "other" });
  window.App.agentGoogle = { consent: () => true };
  resolve({ chat_id: "s" });
  await settle();
  expect(streams[0].body).toMatchObject({ model_id: "m1", google_data_consent: false });
});

it("uses a reset already in flight for the first new question", async () => {
  const { document, calls, toasts, open, replies, ask, streams } = boot({ side: { chat_id: "old", turns: [turnOf("Before", "Earlier.")] } });
  let resolve;
  replies["POST /agent/chats/main1/side"] = () => new Promise(done => { resolve = done; });
  await open();
  document.querySelector(".side-chat-tool[aria-label='Start over']").click();
  toasts[0].onExpire();
  await ask("After");
  expect(calls.filter(([method]) => method === "POST")).toHaveLength(1);
  resolve({ chat_id: "new" });
  await settle();
  expect(streams[0].body.chat_id).toBe("new");
});

it("does not show the old draft if identity changes before the account event", async () => {
  const { window, document, open } = boot();
  await open({ quote: "Old quote" });
  const field = document.querySelector(".side-chat-input");
  field.value = "Old draft";
  field.dispatchEvent(new window.Event("input"));
  window.App.sideChat.close();
  window.auth.currentUser = { uid: "u2", getIdToken: async () => "other" };
  await open();
  expect(field.value).toBe("");
  expect(document.querySelector(".side-chat-quote-text").textContent).toBe("");
});

it("does not send a stopped question when a slow creation still returns", async () => {
  const { document, open, ask, replies, streams } = boot();
  let resolve;
  replies["POST /agent/chats/main1/side"] = () => new Promise(done => { resolve = done; });
  await open();
  await ask("Stop before sending");
  document.querySelector(".side-chat-send").click();
  await settle();
  resolve({ chat_id: "late" });
  await settle();
  expect(streams).toHaveLength(0);
});

it("finds the side chat after losing creation and reuses the first send across a reload", async () => {
  const page = boot();
  await page.open();
  page.replies["POST /agent/chats/main1/side"] = () => { throw new Error("reply lost"); };
  await page.ask("Why?");
  expect(page.streams).toHaveLength(0);
  const empty = { chat_id: "side1", turns: [] };
  page.replies["GET /agent/chats/main1/side"] = () => ({ side: empty });
  await page.ask("Why?");
  expect(page.calls.map(([method]) => method)).toEqual(["GET", "POST", "GET"]);
  const again = boot({ side: empty });
  await again.open();
  await again.ask("Why?");
  expect(again.calls.map(([method]) => method)).toEqual(["GET"]);
  const request = again.streams[0].body.client_request_id;
  expect(request).toBe(page.streams[0].body.client_request_id);
  again.streams[0].reject(new Error("reply lost"));
  await settle();
  again.document.querySelector(".side-chat-problem .side-chat-again").click();
  await settle();
  expect(again.streams[1].body.client_request_id).toBe(request);

  // The original send can still be on its way when the second page reads.
  const other = boot({ side: empty });
  await other.open();
  await other.ask("Why?");
  expect(other.streams[0].body.client_request_id).toBe(request);
  other.streams[0].resolve({ status: 409, data: { recovery_state: "running" } });
  await settle();
  expect(other.watches[0].reconnect).toHaveBeenCalledOnce();
  other.watches[0].end({ data: { turn: turnOf("Why?", "Here") } });
  await settle();
  await other.ask("Why?");
  expect(other.streams[1].body.client_request_id).not.toBe(request);
});

it("repeats a lost reset only against the predecessor and retries the same follow-up", async () => {
  const { document, calls, toasts, open, replies, ask, streams } = boot({ side: { chat_id: "old", turns: [turnOf("Before", "Earlier.")] } });
  let lost = true;
  replies["POST /agent/chats/main1/side"] = () => {
    if (lost) { lost = false; throw new Error("lost"); }
    return { chat_id: "new" };
  };
  await open();
  document.querySelector(".side-chat-tool[aria-label='Start over']").click();
  toasts[0].onExpire();
  await ask("First");
  expect(calls.slice(1).map(call => call[2])).toEqual([{ fresh: true, replaces: "old" }, null, { fresh: true, replaces: "old" }]);
  expect(streams[0].body.chat_id).toBe("new");
  streams[0].resolve({ data: { turn: turnOf("First", "Here") } });
  await settle();
  await ask("More");
  streams[1].reject(new Error("lost"));
  await settle();
  document.querySelector(".side-chat-problem .side-chat-again").click();
  await settle();
  expect(streams[2].body.client_request_id).toBe(streams[1].body.client_request_id);
});

it.each([
  ["answer_unavailable", "unavailable", true],
  ["cancelled", undefined, true],
  ["request_conflict", undefined, false],
  ["request_running", undefined, false],
])("uses a new request only after a definitive refusal (%s)", async (code, recovery_state, spent) => {
  const { open, ask, streams, document } = boot({ side: { chat_id: "side1", turns: [] } });
  await open();
  await ask("First");
  const original = streams[0].body.client_request_id;
  streams[0].resolve({ status: 409, data: { code, recovery_state } });
  await settle();
  document.querySelector(".side-chat-problem .side-chat-again").click();
  await settle();
  expect(streams[1].body.client_request_id === original).toBe(!spent);
  streams[1].reject(new Error("reply lost"));
  await settle();
  await ask("First");
  expect(streams[2].body.client_request_id).toBe(streams[1].body.client_request_id);
});

it.each(["old", "middle", undefined])("checks the predecessor (%s) before sending after a lost reset", async replaces => {
  const { document, replies, toasts, streams, open, ask } = boot({ side: { chat_id: "old", turns: [turnOf("Before", "Earlier.")] } });
  await open();
  replies["POST /agent/chats/main1/side"] = () => { throw new Error("reply lost"); };
  document.querySelector(".side-chat-tool[aria-label='Start over']").click();
  toasts[0].onExpire();
  replies["GET /agent/chats/main1/side"] = () => ({ side: { chat_id: "current", replaces, turns: [] } });
  await ask("First");
  if (replaces === "old") expect(streams[0].body.chat_id).toBe("current");
  else {
    expect(streams).toHaveLength(0);
    expect(document.querySelector(".side-chat-problem").textContent).toContain("Open it again");
  }
});
