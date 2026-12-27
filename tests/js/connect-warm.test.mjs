// While somebody writes to one of their own plans, its program opens on their
// computer (static/js/connect-warm.js): when the page says so, what it leaves
// out, and that the message uses the chat made on the way.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "dev_1";
let ctx, clock;
beforeEach(() => { clock = 1000; });
afterEach(() => { ctx?.window.close(); ctx = null; });

function boot({ able = true, chat = "", chosen = [], guided = null, armed = false, apart = false, needed = false, answering = false, plan = true, begun = null } = {}) {
  const state = { chat, uid: "anna", effort: "high", asked: [] };
  ctx = loadScripts(["static/js/connect-warm.js"], {
    body: '<textarea id="questionInput"></textarea><input id="agentReasoningEffort" value="high">',
    before(w) {
      if (begun) {
        Object.assign(w.document.getElementById("questionInput"), { value: "He" }).focus();
        Object.defineProperty(w.navigator, "userActivation", { value: { hasBeenActive: begun === "typed" } });
      }
      Object.defineProperty(w.performance, "now", { value: () => clock });
      w.App = {
        nativeChat: { isEdit: event => event.typed === true },
        aiConsent: { needed: () => needed },
        connectSeveral: { chosen: () => chosen },
        temporaryChat: { armed: () => armed, unanswered: () => false },
        chatProjects: { guiding: () => guided },
        connectAccess: { apart: () => apart, known: () => ({ id: "f1", access: "folder" }) },
        nextMessage: { asked: () => ({ suggest_next: true }) },
        planChecker: { wish: () => null },
        runRegistry: { getSelectedConversationIdentity: () => (state.chat ? { chatId: state.chat } : null) },
        agentChat: { isSelected: () => true, answering: () => answering, pick: () => ({ model_id: "plan:claude:opus" }) },
        connect: { user: () => state.uid, entry: () => (plan ? { available: true, device_id: MAC, plan: "claude" } : null), isTemporary: () => false,
          devices: () => [{ id: MAC, warm: able, access: true }], chat: id => ({ device: id.split("_")[1] === "other" ? "other" : MAC, chat: id.split("_").at(-1) }),
          chatId: (device, id) => `pc_${device}_${id}`, inFiles: (_, project) => project?.access === "folder",
          ask: vi.fn((device, method, path, body, options) => new Promise((resolve, reject) => state.asked.push({ device, line: `${method} ${path}`, body, options, resolve: id => resolve({ chat_id: id }), reject }))) },
      };
    },
  });
  const { window: w, document: d } = ctx, field = d.getElementById("questionInput");
  const type = (words = "Hello", typed = true) => {
    field.value = words;
    field.dispatchEvent(Object.assign(new w.Event("input", { bubbles: true }), { typed }));
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  return { w, d, state, type, settle, ask: w.App.connect.ask, take: device => w.App.connectWarm.take(device) };
}

describe("the program of a plan opens while its message is written", () => {
  it("says where the message goes and what with, never its words", async () => {
    const page = boot();
    page.type("Something private");
    expect(page.ask).toHaveBeenCalledTimes(1);
    const [{ device, line, body, options }] = page.state.asked;
    expect([device, line, body.chat_id, options]).toEqual([MAC, "POST /chats/warm", undefined, { sign: true }]);
    expect(body).toMatchObject({ model_id: "plan:claude:opus", reasoning_effort: "high", project: { id: "f1", access: "folder" }, suggest_next: true, raises: true });
    expect(JSON.stringify(body)).not.toContain("private");
  });

  it("gives the message the chat made on the way, once and only on that computer", async () => {
    const page = boot();
    page.type();
    page.state.asked[0].resolve("a");
    await page.settle();
    expect(await page.take("dev_2")).toBe("");
    expect(await page.take(MAC)).toBe("pc_dev_1_a");
    expect(await page.take(MAC)).toBe("");
  });

  it("lets a message sent at once wait for the chat that is on its way", async () => {
    const page = boot();
    page.type();
    const taken = page.take(MAC);
    page.state.asked[0].resolve("a");
    expect(await taken).toBe("pc_dev_1_a");
  });

  it("goes on without one where the computer refused", async () => {
    const page = boot();
    page.type();
    const taken = page.take(MAC);
    page.state.asked[0].reject(new Error("away"));
    expect(await taken).toBe("");
  });

  it("speaks once a minute, or when something was chosen anew, and keeps the chat", async () => {
    const page = boot();
    page.type("a");
    page.state.asked[0].resolve("a");
    await page.settle();
    page.type("ab");
    expect(page.ask).toHaveBeenCalledTimes(1);
    page.d.getElementById("agentReasoningEffort").value = "low";
    page.type("abc");
    expect(page.ask).toHaveBeenCalledTimes(2);
    expect(page.state.asked[1].body.chat_id).toBe("a");
    page.state.asked[1].resolve("a");
    await page.settle();
    clock += 61_000;
    page.type("abcd");
    expect(page.ask).toHaveBeenCalledTimes(3);
  });

  it("does not use a chat the computer may have taken away, nor one of another account", async () => {
    const page = boot();
    page.type();
    page.state.asked[0].resolve("a");
    await page.settle();
    page.state.uid = "ben";
    expect(await page.take(MAC)).toBe("");
    page.state.uid = "anna";
    clock += 2 * 60_000;
    expect(await page.take(MAC)).toBe("");
  });

  it("opens the program of a chat that goes on, and makes none for it", async () => {
    const page = boot({ chat: "pc_dev_1_b" });
    page.type();
    expect(page.state.asked[0].body.chat_id).toBe("b");
    page.state.asked[0].resolve("b");
    await page.settle();
    expect(await page.take(MAC)).toBe("");
  });

  it.each([
    ["an older program", { able: false }], ["a model of consens", { plan: false }], ["several models at once", { chosen: ["a", "b"] }],
    ["instructions the computer does not know yet", { guided: "p1" }], ["a temporary chat", { armed: true }], ["a copy of its own", { apart: true }],
    ["nobody agreed yet", { needed: true }], ["an answer that is being written", { answering: true }], ["a chat that moves here", { chat: "pc_other_b" }],
  ])("stays quiet for %s", (_, options) => {
    const page = boot(options);
    page.type();
    expect(page.ask).not.toHaveBeenCalled();
  });

  it("counts the letters that brought its file, but not a draft nobody touched", () => {
    expect(boot({ begun: "typed" }).ask).toHaveBeenCalledTimes(1);
    ctx.window.close();
    expect(boot({ begun: "restored" }).ask).not.toHaveBeenCalled();
  });

  it("stays quiet for a draft that comes back with the page, and for an empty field", () => {
    const page = boot();
    page.type("Hello", false);
    page.type("  ");
    expect(page.ask).not.toHaveBeenCalled();
  });
});
