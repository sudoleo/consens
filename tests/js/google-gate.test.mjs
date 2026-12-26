// static/js/google-gate.js: what the composer knows of Google before Google's
// own files are there. Accounts without Google never load them, and a chat
// with Google data blocks a message from the first moment on.
import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const chat = "b".repeat(32);
const settle = () => new Promise(done => setTimeout(done, 5));

function boot({ basis = null, offer = { configured: false, drive: null, connections: [] }, arrives = true, hint = null } = {}) {
  const loads = [], requests = [];
  const real = { refreshControls: vi.fn(), refreshActions: vi.fn(async () => {}), consent: vi.fn(), config: vi.fn(async () => ({})), open: vi.fn() };
  const ctx = loadScripts(["static/js/google-gate.js"], {
    body: '<textarea id="questionInput"></textarea><button id="attachTrigger"></button>',
    before(w) {
      w.auth = { currentUser: { uid: "owner", getIdToken: async () => "token" } };
      if (hint) w.sessionStorage.setItem("consens.googleHint.owner", JSON.stringify(hint));
      w.updateQuestionInputAccess = vi.fn();
      w.fetch = vi.fn(async url => { requests.push(url); return { ok: true, json: async () => offer }; });
      w.App = {
        agentChat: { isSelected: () => true, canUse: () => true },
        attachments: { hasDriveFiles: () => false },
        runRegistry: { getSelectedConversationIdentity: () => basis, visible: () => null },
        later: { load: vi.fn(async (name, options) => {
          loads.push([name, options?.quiet === true]);
          if (arrives) w.App.agentGoogle = real;
          return arrives;
        }) },
      };
    },
  });
  return { ...ctx, App: ctx.window.App, loads, requests, real };
}
const type = ctx => ctx.document.getElementById("questionInput").dispatchEvent(new ctx.window.Event("input", { bubbles: true }));

describe("before Google's files are there", () => {
  it("asks once whether there is Google, and an account without it never loads them", async () => {
    const ctx = boot();
    type(ctx); type(ctx);
    await settle();
    ctx.document.getElementById("attachTrigger").click(); type(ctx);
    await settle();
    expect(ctx.requests).toEqual(["/agent/google/connections"]);
    expect(ctx.loads).toEqual([]);
    expect(ctx.App.agentGoogle.selection()).toBeNull();
    expect(ctx.App.agentGoogle.blocker()).toBeNull();
  });

  it("loads them where the installation offers Google, with the answer it already has", async () => {
    const offer = { configured: true, connections: [{ id: "a" }], drive: null };
    const ctx = boot({ offer });
    type(ctx);
    await vi.waitFor(() => expect(ctx.real.config).toHaveBeenCalled());
    expect(ctx.loads).toEqual([["google", true]]);
    expect(await ctx.App.googleGate.takeConnections()).toEqual(offer);
    expect(await ctx.App.googleGate.takeConnections()).toBeNull();
    expect(ctx.App.googleGate.hint()).toEqual({ configured: true, accounts: 1, drive: false });
  });

  it("asks the server for no actions of a chat without Google data", async () => {
    const ctx = boot({ basis: { chatId: chat, googleData: false } });
    const seen = [];
    ctx.window.addEventListener("consensio:agent-actions-change", event => seen.push(event.detail));
    await ctx.App.agentGoogle.refreshActions(chat);
    await ctx.App.agentGoogle.refreshActions(chat, true);
    expect(ctx.requests).toEqual([]);
    expect(ctx.loads).toEqual([]);
    // Whoever follows the chat on screen still hears of the change, once.
    expect(seen).toEqual([{ chatId: chat, pending: 0, googleData: false }]);
  });

  it("blocks a chat with Google data until it has the consent, also when they cannot come", async () => {
    const ctx = boot({ basis: { chatId: chat, googleData: true }, arrives: false });
    ctx.App.agentGoogle.refreshControls();
    await settle();
    expect(ctx.loads).toEqual([["google", true]]);
    expect(ctx.App.agentGoogle.usesGoogle()).toBe(true);
    expect(ctx.App.agentGoogle.blocker()).toMatchObject({ action: "google-consent" });
    expect(() => ctx.App.agentGoogle.selection()).toThrow(/Allow sharing/);
    expect(ctx.App.agentGoogle.consent()).toBe(false);
    ctx.App.agentGoogle.noteGoogleData(chat, true, true);
    expect(ctx.App.agentGoogle.blocker()).toBeNull();
    expect(ctx.App.agentGoogle.consent()).toBe(true);
    // The next account starts without it.
    ctx.window.dispatchEvent(new ctx.window.CustomEvent("consensio:auth-state"));
    expect(ctx.App.agentGoogle.consent()).toBe(false);
  });

  it.each(["copy", "login", "round trip"])("drops consent when the context changes while loading (%s)", async change => {
    const basis = { chatId: chat, googleData: true };
    const { App, real } = boot({ basis });
    App.authState = { generation: 1 };
    let choice = 1;
    App.runRegistry.intent = () => choice;
    App.agentGoogle.consent(true);
    if (change === "copy") basis.chatId = "c".repeat(32);
    else if (change === "round trip") choice += 2;
    else App.authState.generation += 2;
    await settle();
    expect(real.refreshControls).toHaveBeenCalled();
    expect(real.consent).not.toHaveBeenCalled();
  });

  it("hands a given consent on to them", async () => {
    const ctx = boot({ basis: { chatId: chat, googleData: true } });
    ctx.App.agentGoogle.consent(true);
    await vi.waitFor(() => expect(ctx.real.consent).toHaveBeenCalledWith(true));
  });

  it("loads them at once in a tab that knows of Google", async () => {
    const ctx = boot({ hint: { configured: true, accounts: 1, drive: true } });
    expect(ctx.App.agentGoogle.knownDrive()).toBe(true);
    ctx.App.agentGoogle.refreshControls();
    await vi.waitFor(() => expect(ctx.real.refreshControls).toHaveBeenCalled());
  });
});
