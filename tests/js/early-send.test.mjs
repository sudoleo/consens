import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function boot({ guestQuestion = false, restoringFiles = false, before = () => {} } = {}) {
  const { window: w } = loadScripts(["static/js/app-core.js", "static/js/early-send.js"], {
    body: '<textarea id="questionInput"></textarea><button disabled id="sendButton"></button><button id="attachTrigger"></button>',
    before(window) {
      window.auth = { currentUser: { uid: "u", emailVerified: true } };
      if (restoringFiles) window.document.body.insertAdjacentHTML("beforeend", '<div id="attachmentBar"></div>');
      window.App = {
        composerInvite: { waitingAfterLogin: () => guestQuestion },
        authState: { uid: "u", generation: 1 }, toast: vi.fn(() => ({ cancel: vi.fn() })),
        runRegistry: { intent: () => 1, awaited: () => false, getSelectedConversationIdentity: () => null, opening: () => "", visible: () => null },
        runMode: { preference: () => "agent", effective: () => "agent" },
        userSettings: { status: () => ({ loaded: true }) },
      };
    },
  });
  const input = w.document.querySelector("textarea"), send = w.document.querySelector("button");
  const type = text => { input.value = text; input.dispatchEvent(new w.Event("input")); };
  before(w);
  w.App.earlySend.start();
  type("My draft");
  const real = vi.fn();
  const ready = () => {
    w.sendQuestion = real;
    w.App.agentAccess = { uid: "u", allowed: true };
    w.App.earlySend.ready(true);
  };
  return { w, type, input, send, ready, real };
}

describe("sending while app.js is on its way", () => {
  it.each([{ guestQuestion: true }, { restoringFiles: true }])(
    "leaves a pending login or files to the full composer (%o)", flags => {
      const { w, send } = boot(flags);
      expect(w.sendQuestion).toBeUndefined();
      expect(send.disabled).toBe(true);
    });

  it("leaves a draft and offers a reload if the second stage fails", () => {
    const { w, send, input } = boot();
    send.click();
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    expect(w.sendQuestion).toBeUndefined();
    expect(send.disabled).toBe(true);
    expect(input.value).toBe("My draft");
    expect(w.App.toast.mock.lastCall[0].action.label).toBe("Reload");
  });

  // A quick 404 is over before Firebase has said who is signed in.
  it("takes no press when the second stage had failed before the account came", () => {
    const { w, send, input } = boot({ before: w => w.document.dispatchEvent(new w.Event("DOMContentLoaded")) });
    expect(w.sendQuestion).toBeUndefined();
    expect(send.disabled).toBe(true);
    expect(input.value).toBe("My draft");
    expect(w.App.toast.mock.lastCall[0].action.label).toBe("Reload");
  });

  it.each([false, true])("cancels the early send as soon as the attachment menu opens (ready %s)", async alreadyReady => {
    const { w, input, send, ready, real } = boot();
    send.click();
    if (alreadyReady) ready();
    w.document.getElementById("attachTrigger").click();
    if (!alreadyReady) ready();
    await Promise.resolve();
    expect(real).not.toHaveBeenCalled();
    expect(input.value).toBe("My draft");
  });

  it("waits for the account's own settings before the question goes out", async () => {
    const { w, send, ready, real } = boot();
    let loaded = false;
    w.App.userSettings.status = () => ({ loaded });
    w.updateQuestionInputAccess = () => w.App.earlySend.ready(true);
    send.click();
    ready();
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(real).not.toHaveBeenCalled();
    loaded = true;
    w.dispatchEvent(new w.Event("consensio:settings-loaded"));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(real).toHaveBeenCalledTimes(1);
  });

  it.each([[{ message: "Loading your plans…", loading: true }, true], [{ message: "Your Mac is asleep." }, false]])(
    "goes on waiting only for what is still loading (%o)", async (blocker, waits) => {
      const { w, send, ready, real } = boot();
      send.click();
      w.sendQuestion = real;
      w.App.agentAccess = { uid: "u", allowed: true };
      w.App.agentChat = { isSelected: () => true, sendBlocker: () => blocker };
      w.App.earlySend.ready(false);
      ready();
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(real).toHaveBeenCalledTimes(waits ? 1 : 0);
    });

  it("keeps one gesture until the account and the actual composer can send", async () => {
    const { w, input, send, ready, real } = boot();
    expect(send.disabled).toBe(false);
    send.click();
    input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter" }));
    expect(input.value).toBe("My draft");
    w.sendQuestion = real;
    w.App.earlySend.ready(false);
    await Promise.resolve();
    expect(real).not.toHaveBeenCalled();
    ready();
    ready();
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(real).toHaveBeenCalledTimes(1);
  });

  it.each(["edit", "account", "generation", "chat", "mode", "fallback", "files", "pagehide", "cancel"])(
    "leaves the draft alone after a change of %s", async change => {
      const { w, type, send, ready, real } = boot();
      send.click();
      if (change === "edit") { type("other"); type("My draft"); }
      if (change === "account") w.auth.currentUser.uid = "other";
      if (change === "generation") w.App.authState.generation++;
      if (change === "chat") w.App.runRegistry.intent = () => 2;
      if (change === "fallback") w.App.runMode.effective = () => "compare";
      if (change === "mode") w.App.runMode.preference = () => "compare";
      if (change === "files") w.pendingAttachments = [{ name: "test" }];
      if (change === "pagehide") w.dispatchEvent(new w.Event("pagehide"));
      if (change === "cancel") w.App.toast.mock.calls[0][0].action.onAction();
      ready();
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(real).not.toHaveBeenCalled();
    });
});
