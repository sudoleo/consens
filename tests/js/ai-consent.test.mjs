import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// static/js/ai-consent.js: the one question before an account's first
// question goes to the AI providers (app/services/ai_consent.py), asked as
// the last step of the first-run dialog (first-run.js).
const contexts = [];

function boot({ answer = true, saved = true, uid = "u1" } = {}) {
  const calls = { asked: [], applied: [], posts: [] };
  const ctx = loadScripts(["static/js/request-deadline.js", "static/js/ai-consent.js"], {
    before(window) {
      window.auth = { currentUser: uid ? { uid, getIdToken: async () => "token-" + uid } : null };
      window.MODEL_FAMILIES = [
        { label: "OpenAI", citationLabel: "OpenAI", icon: "/static/chatgpt.png", iconClass: "chatgpt-logo" },
        { label: "Anthropic", citationLabel: "Anthropic Claude", icon: "/static/claude.png" },
        { label: "Qwen" },
      ];
      window.fetch = async (url, options) => {
        calls.posts.push([url, options]);
        return { ok: saved };
      };
      window.App = {
        firstRun: {
          ask: async options => {
            calls.asked.push(options);
            return answer && await options.onAgree() ? { view: "answer", memory: true } : null;
          },
          apply: choice => calls.applied.push(choice),
        },
      };
    },
  });
  contexts.push(ctx);
  return { ...ctx, App: ctx.window.App, calls };
}
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

describe("before the first question", () => {
  it("asks nothing while the account's answer is not known: the server is the gate", async () => {
    const { App, calls } = boot();
    expect(await App.aiConsent.ensure()).toBe(true);
    App.aiConsent.set("u1", undefined);
    expect(await App.aiConsent.ensure()).toBe(true);
    App.aiConsent.set("u1", true);
    expect(await App.aiConsent.ensure()).toBe(true);
    expect(calls.asked).toEqual([]);
  });

  it("asks only for the yes before a message to the user's own plan, and says that it holds for consens too", async () => {
    const { App, calls } = boot();
    App.t = (text, vars) => text.replace("{provider}", vars?.provider);
    App.aiConsent.set("u1", false);
    expect(await App.aiConsent.ensure({ certain: true, plan: "ChatGPT" })).toBe(true);
    expect(calls.asked[0].steps).toEqual(["consent"]);
    expect(calls.asked[0].lead).toBe("Your question goes to ChatGPT through your computer. If you pick a model from consens later, your yes holds there too.");
    expect(calls.asked[0].providers).toHaveLength(3);
    expect(calls.applied).toEqual([]);
    expect(calls.posts).toHaveLength(1);
  });

  // A message to the user's own plan goes past the server's gate.
  it("sends to the user's own plan only with a yes that is known", async () => {
    const no = boot({ answer: false });
    expect(await no.App.aiConsent.ensure({ certain: true })).toBe(false);
    no.App.aiConsent.set("someone-else", true);
    expect(await no.App.aiConsent.ensure({ certain: true })).toBe(false);
    expect(no.calls.asked).toHaveLength(2);
    const yes = boot();
    expect(await yes.App.aiConsent.ensure({ certain: true })).toBe(true);
    expect(await yes.App.aiConsent.ensure({ certain: true })).toBe(true);
    expect(yes.calls.asked).toHaveLength(1);
    const known = boot();
    known.App.aiConsent.set("u1", true);
    expect(await known.App.aiConsent.ensure({ certain: true })).toBe(true);
    expect(known.calls.asked).toEqual([]);
    const guest = boot({ uid: "" });
    expect(await guest.App.aiConsent.ensure({ certain: true })).toBe(false);
    const bare = boot();
    delete bare.App.firstRun;
    expect(await bare.App.aiConsent.ensure({ certain: true })).toBe(false);
  });

  it("names the providers with their logos, saves the yes once, applies the choice and then sends without asking", async () => {
    const { App, calls } = boot();
    App.aiConsent.set("u1", false);
    expect(await App.aiConsent.ensure()).toBe(true);
    expect(calls.asked).toHaveLength(1);
    expect(calls.asked[0].providers).toEqual([
      { text: "OpenAI", icon: "/static/chatgpt.png", iconClass: "chatgpt-logo" },
      { text: "Anthropic Claude", icon: "/static/claude.png", iconClass: undefined },
      { text: "Qwen", icon: undefined, iconClass: undefined },
    ]);
    expect(calls.applied).toEqual([{ view: "answer", memory: true }]);
    expect(calls.posts).toEqual([["/api/my/ai-consent", { method: "POST", headers: { Authorization: "Bearer token-u1" }, signal: expect.anything() }]]);
    expect(await App.aiConsent.ensure()).toBe(true);
    expect(calls.asked).toHaveLength(1);
  });

  it("sends and sets nothing when the dialog is closed, and asks again next time", async () => {
    const { App, calls } = boot({ answer: false });
    App.aiConsent.set("u1", false);
    expect(await App.aiConsent.ensure()).toBe(false);
    expect(await App.aiConsent.ensure()).toBe(false);
    expect(calls.asked).toHaveLength(2);
    expect(calls.posts).toEqual([]);
    expect(calls.applied).toEqual([]);
  });

  it("does not send when the yes could not be saved", async () => {
    const { App, calls } = boot({ saved: false });
    App.aiConsent.set("u1", false);
    expect(await App.aiConsent.ensure()).toBe(false);
    expect(calls.posts).toHaveLength(1);
    expect(calls.applied).toEqual([]);
    expect(App.aiConsent.needed()).toBe(true);
  });

  it("asks once for two quick Sends", async () => {
    const { App, calls } = boot();
    App.aiConsent.set("u1", false);
    const both = await Promise.all([App.aiConsent.ensure(), App.aiConsent.ensure()]);
    expect(both).toEqual([true, true]);
    expect(calls.asked).toHaveLength(1);
  });

  it("never asks for another account than the one signed in", async () => {
    const { App, calls } = boot({ uid: "u2" });
    App.aiConsent.set("u1", false);
    expect(await App.aiConsent.ensure()).toBe(true);
    App.aiConsent.set("u2", false);
    App.aiConsent.clear();
    expect(await App.aiConsent.ensure()).toBe(true);
    expect(calls.asked).toEqual([]);
  });
});

describe("a refusal from the server", () => {
  it("makes the next Send ask; any other refusal changes nothing", async () => {
    const { App, calls } = boot();
    App.aiConsent.set("u1", true);
    expect(App.aiConsent.refused({ code: "limit_reached" })).toBe(false);
    expect(App.aiConsent.needed()).toBe(false);
    expect(App.aiConsent.refused({ error_code: "ai_consent_required" })).toBe(true);
    expect(App.aiConsent.needed()).toBe(true);
    expect(await App.aiConsent.ensure()).toBe(true);
    expect(calls.asked).toHaveLength(1);
  });
});

describe("window.sendQuestion", () => {
  function sender({ agent = true, agreed = true, leaves = false } = {}) {
    const calls = { chosen: 0, said: 0, agentSends: 0, asked: 0, prepared: 0, hidden: 0 };
    const ctx = loadScripts(["static/js/query-send.js"], {
      body: '<textarea id="questionInput">Is it safe?</textarea><button id="sendButton"></button>',
      before(window) {
        window.App = {
          runRegistry: { opening: () => "", stay: () => {}, intent: () => calls.chosen, visible: () => null, claimStartAction: () => true, getSelectedConversationBasis: () => null },
          composerInvite: { sendAsGuest: () => false },
          agentChat: { isSelected: () => agent, send: async () => { calls.agentSends += 1; } },
          aiConsent: { ensure: async () => { calls.asked += 1; if (leaves) calls.chosen += 1; return agreed; } },
          getSelectedModelCount: () => 2,
          showPopup: () => { calls.said += 1; },
          usageLimit: { blockIfExhausted: () => false, hide: () => { calls.hidden += 1; } },
        };
        window.updateQuestionInputAccess = () => true;
        window.validateInputText = () => true;
        window.fetch = async () => { calls.prepared += 1; return { ok: false, json: async () => ({}) }; };
      },
    });
    contexts.push(ctx);
    return { window: ctx.window, calls };
  }

  it("sends an Agent message only after the yes", async () => {
    const no = sender({ agreed: false });
    await no.window.sendQuestion();
    expect(no.calls).toMatchObject({ asked: 1, agentSends: 0 });
    const yes = sender();
    await yes.window.sendQuestion();
    expect(yes.calls).toMatchObject({ asked: 1, agentSends: 1 });
  });

  it.each([true, false])("sends nothing in the chat chosen while it was asked (agent: %s)", async agent => {
    const { window, calls } = sender({ agent, leaves: true });
    await window.sendQuestion();
    expect(calls).toMatchObject({ asked: 1, agentSends: 0, prepared: 0, said: 0 });
    expect(window.document.getElementById("questionInput").value).toBe("Is it safe?");
  });

  // The card says the question is still in the box; once it went as an
  // Agent message, that is no longer true.
  it("takes a Compare refusal away when the question goes to Agent", async () => {
    const no = sender({ agreed: false });
    await no.window.sendQuestion();
    expect(no.calls.hidden).toBe(0);
    const yes = sender();
    await yes.window.sendQuestion();
    expect(yes.calls).toMatchObject({ hidden: 1, agentSends: 1 });
  });

  it("starts no Compare run without it", async () => {
    const { window, calls } = sender({ agent: false, agreed: false });
    await window.sendQuestion();
    expect(calls).toMatchObject({ asked: 1, prepared: 0 });
    expect(window.document.getElementById("questionInput").value).toBe("Is it safe?");
  });
});
