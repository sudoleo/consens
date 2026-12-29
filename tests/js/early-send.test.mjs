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

const settled = () => new Promise(resolve => setTimeout(resolve, 5));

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

  it.each(["before", "after"])("says so when the reader left %s the app was ready, and sends on their tap", async left => {
    const { w, input, send, ready, real } = boot();
    let hidden = false;
    Object.defineProperty(w.document, "hidden", { configurable: true, get: () => hidden });
    const leave = value => { hidden = value; w.document.dispatchEvent(new w.Event("visibilitychange")); };
    send.click();
    expect(w.App.toast.mock.lastCall[0].message).toBe("Will be sent when ready");
    if (left === "after") ready();
    leave(true);
    ready();
    await settled();
    leave(false);
    ready();
    await settled();
    expect(real).not.toHaveBeenCalled();
    expect(input.value).toBe("My draft");
    const offer = w.App.toast.mock.lastCall[0];
    expect([offer.message, offer.action.label]).toEqual(["Not sent yet", "Send now"]);
    offer.action.onAction();
    offer.action.onAction();
    expect(real).toHaveBeenCalledTimes(1);
  });

  it.each(["text", "chat", "account"])("takes the offer back with another %s", async change => {
    const { w, type, send, ready, real } = boot();
    send.click();
    w.dispatchEvent(new w.Event("pagehide"));
    ready();
    const offer = w.App.toast.mock.lastCall[0], line = w.App.toast.mock.results.at(-1).value;
    if (change === "text") type("Something else");
    if (change === "chat") {
      w.App.runRegistry.getSelectedConversationIdentity = () => ({ chatId: "other" });
      w.dispatchEvent(new w.CustomEvent("consensio:run-registry-change"));
    }
    if (change === "account") {
      w.auth.currentUser = null;
      w.dispatchEvent(new w.CustomEvent("consensio:auth-state"));
    }
    expect(line.cancel).toHaveBeenCalled();
    offer.action.onAction();
    expect(real).not.toHaveBeenCalled();
  });

  it("does not send on the Enter that confirms a word", () => {
    const { w, input } = boot();
    input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
    expect(w.App.toast).not.toHaveBeenCalled();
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

describe("sending while only the models load", () => {
  function full({ chat = null, mode = "agent" } = {}) {
    const booted = boot({ before: w => { w.sendQuestion = () => {}; } });
    const { w, real } = booted;
    const state = { loading: true, chat };
    w.App.agentAccess = { uid: "u", allowed: true };
    w.App.runMode = { preference: () => mode, effective: () => "agent" };
    w.App.agentChat = { isSelected: () => true, sendBlocker: () => (state.loading ? { message: "Loading", loading: true } : null) };
    w.App.runRegistry.getSelectedConversationIdentity = () => state.chat;
    w.App.sendLoading = () => state.loading;
    w.App.composerInvite.forgetPending = vi.fn();
    w.updateQuestionInputAccess = () => w.App.earlySend.ready(!state.loading);
    // Like query-send.js.
    w.sendQuestion = () => { if (!w.App.earlySend.hold()) real(); };
    const loaded = () => { state.loading = false; w.updateQuestionInputAccess(); };
    return { ...booted, state, loaded };
  }

  // An open Agent chat stays in Agent, also where new chats start in Compare.
  it.each([{}, { chat: { chatId: "c1" }, mode: "compare" }])("sends one press once (%o)", async options => {
    const { w, real, loaded } = full(options);
    w.pendingAttachments = [{ name: "a.pdf" }];
    w.sendQuestion();
    w.sendQuestion();
    expect(w.App.earlySend.waiting()).toBe(true);
    await settled();
    expect(real).not.toHaveBeenCalled();
    loaded();
    loaded();
    await settled();
    expect(real).toHaveBeenCalledTimes(1);
    expect(w.App.earlySend.waiting()).toBe(false);
  });

  it.each(["chat", "files", "text", "run"])("sends nothing after another %s", async change => {
    const { w, state, type, real, loaded } = full();
    w.sendQuestion();
    if (change === "chat") state.chat = { chatId: "other" };
    if (change === "files") w.pendingAttachments = [{ name: "late.pdf" }];
    if (change === "text") type("Other");
    if (change === "run") w.isRunActive = () => true;
    loaded();
    await settled();
    expect(real).not.toHaveBeenCalled();
  });

  it.each(["attachment", "quote", "project", "run"])("retires the retry offer after a change of %s", change => {
    const { w, real, loaded } = full();
    w.pendingAttachments = [{ name: "same.pdf", data: "YQ==" }];
    w.App.composerDrafts = { current: () => "project:a" };
    w.sendQuestion();
    w.dispatchEvent(new w.Event("pagehide"));
    const offer = w.App.toast.mock.lastCall[0], line = w.App.toast.mock.results.at(-1).value;
    loaded();
    if (change === "attachment") {
      w.pendingAttachments = [{ name: "same.pdf", data: "Yg==" }];
      w.dispatchEvent(new w.Event("consensio:attachments-change"));
      expect(line.cancel).toHaveBeenCalled();
    }
    if (change === "quote") w.App.quote = { snapshot: () => "added later" };
    if (change === "project") w.App.composerDrafts.current = () => "project:b";
    if (change === "run") w.isRunActive = () => true;
    offer.action.onAction();
    expect(real).not.toHaveBeenCalled();
  });

  it("leaves Send alone once nothing loads", () => {
    const { w, real, loaded } = full();
    loaded();
    w.sendQuestion();
    expect(real).toHaveBeenCalledTimes(1);
    expect(w.App.toast).not.toHaveBeenCalled();
  });
});
