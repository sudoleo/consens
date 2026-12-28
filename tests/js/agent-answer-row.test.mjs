import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

/**
 * The row under an Agent answer (agent-review.js) with its actions (Copy,
 * Watch, Share), as the live run builds it from the server's frames: the
 * modules themselves, not stand-ins, so what the reader sees is what is
 * recorded.
 */
const BODY = `<textarea id="questionInput"></textarea><div id="threadHistory" hidden></div>
  <div id="threadAsk" class="thread-ask" hidden><div class="thread-ask-bubble"><div class="thread-ask-text" id="threadAskText"></div></div></div>
  <div id="agentModelControls"><div class="select-wrapper agent-model-picker"><select id="agentModelDropdown"></select></div>
  <div class="select-wrapper agent-effort-control"><select id="agentReasoningEffort"></select></div><button id="agentModelsRetry" hidden></button></div>
  <section id="agentAnswer" class="agent-answer" hidden>
  <div id="agentAnswerActivity" class="agent-answer-activity"></div><div id="agentAnswerBody" class="consensus-answer-body"></div><p id="agentAnswerError" hidden></p><button id="agentRecover" hidden></button></section>
  <dialog id="shareModal" class="modal"><div class="modal-content"><h2 id="shareModalTitle"></h2><div id="shareModalBody"></div></div></dialog>`;
const CATALOG = { default_model_id: "deepseek/deepseek-v4.1-flash", models: [
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", reasoning_efforts: ["default"], reasoning_available: false }] };
const CHAT = "a".repeat(32);
const TURN = "b".repeat(32);
const QUESTION = "Where does the race start this year?";
const respond = data => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => structuredClone(data) });
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

async function agentRun() {
  let handlers, resolve;
  const app = loadScripts(["static/js/user-settings.js", "static/js/run-mode.js", "static/js/run-registry.js", "static/js/dictated-text.js", "static/js/composer-drafts.js", "static/js/token-budget.js",
    "static/js/model-picker.js", "static/js/request-deadline.js", "static/js/agent-activity.js", "static/js/agent-review.js",
    "static/js/agent-chat.js", "static/js/run-view.js",
    "static/js/modal-dialog.js", "static/js/watch-state.js", "static/js/answer-copy.js", "static/js/answer-share.js", "static/js/share-dialog.js",
    "static/js/watch-fields.js", "static/js/watch.js"], {
    body: BODY,
    before(window) {
      window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      window.auth = { currentUser: { uid: "owner", getIdToken: async () => "verified" } };
      window.App = { agentAccess: { uid: "owner", allowed: true }, showPopup: vi.fn(), trackAppEvent: vi.fn(),
        modelPrefs: [], getModelOptionLabel: option => option?.textContent || "" };
      window.injectMarkdown = (el, markdown) => { el.textContent = markdown; };
      window.fetch = vi.fn(async url => String(url).startsWith("/agent/") ? respond(CATALOG)
        : String(url) === "/api/my/watches" ? respond({ watches: [], limits: {} }) : respond({ chat: { id: CHAT } }));
      window.streamSSERequest = vi.fn((_u, _p, _s, received) => { handlers = received; return new Promise(r => { resolve = r; }); });
      window.acceptPersistedConsensusBookmark = vi.fn();
    },
  });
  const { window: w, document: d } = app;
  d.dispatchEvent(new w.Event("DOMContentLoaded"));
  w.App.runMode.set("agent");
  await vi.waitFor(() => expect(d.getElementById("agentModelDropdown").disabled).toBe(false));
  w.App.agentActivity.reveal = vi.fn();
  d.getElementById("questionInput").value = QUESTION;
  const sent = w.App.agentChat.send();
  await vi.waitFor(() => expect(handlers).toBeDefined());
  return { ...app, handlers, sent, end: data => resolve({ ok: true, data }) };
}

// What the reader sees under the answer, in its order. The "…" shows only
// on a phone, and there only with a cell it holds (agent-chat.css).
function seen(document) {
  const body = document.getElementById("agentAnswerBody");
  const row = body._agentReview?.isConnected && !body._agentReview.hidden ? body._agentReview : null;
  const line = document.querySelector(".agent-check-status")?.textContent;
  const parts = row ? [...row.children].filter(node => !node.hidden && !node.classList.contains("visually-hidden")
    && !node.classList.contains("agent-more-pill")).map(node =>
    node.matches(".agent-evidence-links") ? [...node.children].map(b => `${b.getAttribute("aria-label")}${b.disabled ? " (waiting)" : ""}`).join(" | ")
      : node.matches(".consensus-share-pill") ? node.getAttribute("aria-label") : node.textContent) : [];
  return [...parts, ...(line ? [`line: ${line}`] : [])];
}

describe("the row under an Agent answer", () => {
  // agent_delegation._finish_merged with the reviewers off: the answer is
  // fixed as a version still "required", the chat handed over with the
  // turn still pending, the review settles "off", and the run's end, after
  // the link check and the saves, brings the completed turn.
  it("stands once, with its actions, under an answer nobody reviews", async () => {
    const { window: w, document: d, dom, handlers, sent, end } = await agentRun();
    const body = d.getElementById("agentAnswerBody");
    const text = "Monaco hosts the start [S1].";
    const sources = [{ url: "https://www.uci.org/rules", title: "UCI" }, { url: "https://example.org/b", title: "B" }];
    const review = status => ({ version: 1, status, answer_hash: "h", answer_version: 1, comparisons: [], mode: "audit",
      versions: [{ id: 1, text, hash: "h", status, comparison_ids: [] }], audit: { reviewers: [], setting: "off" },
      ...(status === "off" ? { checks: [] } : {}) });
    const turn = (status, agentReview) => ({ id: TURN, question: QUESTION, consensus: text, status, mode: "Agent",
      execution_mode: "agent", sources, agent_review: agentReview });
    const states = [];
    const look = () => { const now = seen(d); if (JSON.stringify(now) !== JSON.stringify(states.at(-1) || [])) states.push(now); };

    handlers.delta.append(text);
    await settle(); look();
    handlers.review.receive({ review: review("required") });
    await settle(); look();
    handlers.handover.receive({ response: text, chat_id: CHAT, turn_id: TURN, sources,
      turn: turn("pending", review("required")), bookmark_meta: { id: "saved" } });
    await sent;
    await settle(); look();
    handlers.review.receive({ review: review("off") });
    await settle(); look();
    expect(body.classList.contains("is-answer-checking")).toBe(false);
    end({ response: text, chat_id: CHAT, turn_id: TURN, sources, turn: turn("completed", review("off")),
      bookmark_meta: { id: "saved" } });
    await settle(); look();

    // Never "Reviewing the answer…", never a row that makes room later:
    // one state, the last.
    expect(states).toEqual([["2 sources", "Copy answer", "Start a Watch in this chat", "Share this answer publicly",
      "Not reviewed · reviewers off"]]);
    expect(w.App.agentActivity.reveal.mock.calls.filter(([node]) => node === body._agentReview)).toEqual([[body._agentReview, { lift: false }]]);
    // And it stays: a later projection changes nothing in it (an attribute
    // set to the value it had is no change).
    const changes = [];
    new w.MutationObserver(records => changes.push(...records.filter(record => record.type !== "attributes"
      || record.oldValue !== record.target.getAttribute(record.attributeName))))
      .observe(body._agentReview, { childList: true, subtree: true, characterData: true, attributes: true, attributeOldValue: true });
    w.App.runRegistry.update(w.App.runRegistry.visible().runId, () => {});
    await settle();
    expect(changes).toEqual([]);
    dom.window.close();
  });
});
