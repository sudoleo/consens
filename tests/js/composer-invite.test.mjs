import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// static/js/composer-invite.js: a guest's Send, the send after sign-in, the
// example questions and the source of the "ask" event.
const body = '<textarea id="questionInput"></textarea><button id="sendButton"></button>'
  + '<div id="composerStarters">'
  + '<button type="button" class="composer-starter" data-starter="vat" data-question="Do I charge VAT?">VAT?</button>'
  + '<button type="button" class="composer-starter" data-starter="check" data-question="Check this AI answer:&#10;&#10;">Check</button>'
  + '</div>';
const PENDING = "consensio.sendAfterLogin.v1";
const contexts = [];

function boot({ guest = true, pending = null, basis = null } = {}) {
  const calls = { drafts: [], modals: [], events: [], sends: 0 };
  const ctx = loadScripts(["static/js/composer-invite.js"], {
    body,
    before(window) {
      if (pending) window.localStorage.setItem(PENDING, JSON.stringify(pending));
      window.App = {
        isGuestComposer: () => guest,
        saveQuestionDraft: value => calls.drafts.push(value),
        openAuthModal: (...args) => calls.modals.push(args),
        trackAppEvent: (name, data) => calls.events.push([name, data]),
        runRegistry: { visible: () => null, getSelectedConversationBasis: () => basis },
      };
      window.userCanAskQuestions = () => !guest;
      window.updateQuestionInputAccess = () => {};
      // Like query-send.js: the "ask" (trackAsk) is read while sending.
      window.sendQuestion = async () => {
        calls.sends += 1;
        calls.sentText = window.document.getElementById("questionInput").value;
        calls.ask = window.App.composerInvite.takeAskContext();
      };
    },
  });
  contexts.push(ctx);
  // A deferred bundle runs after parsing; jsdom is still "loading" here.
  ctx.document.dispatchEvent(new ctx.window.Event("DOMContentLoaded"));
  return { ...ctx, App: ctx.window.App, input: ctx.document.getElementById("questionInput"), calls };
}
const tick = window => new Promise(resolve => window.setTimeout(resolve, 5));
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

describe("a question asked outside the app", () => {
  it("joins a draft instead of replacing it", () => {
    const { App, input } = boot({ guest: false });
    App.questionLink = { showStart() {} };
    App.composerInvite.ask(" 1 + 1 & more? ");
    expect(input.value).toBe("1 + 1 & more?");
    App.composerInvite.ask("And why?");
    expect(input.value).toBe("1 + 1 & more?\n\nAnd why?");
    expect(App.composerInvite.takeAskContext().source).toBe("link");
  });
});

describe("a guest's Send", () => {
  it("is not handled for an account", () => {
    const { App, calls } = boot({ guest: false });
    expect(App.composerInvite.sendAsGuest()).toBe(false);
    expect(calls.modals).toEqual([]);
  });

  it("keeps the question, remembers the send and opens the sign-up with the reason", () => {
    const { App, input, window, calls } = boot();
    input.value = "  Is creatine safe for teenagers?  ";
    expect(App.composerInvite.waitingAfterLogin()).toBe(false);
    expect(App.composerInvite.sendAsGuest()).toBe(true);
    expect(App.composerInvite.waitingAfterLogin()).toBe(true);
    expect(calls.drafts).toEqual([input.value]);
    const pending = JSON.parse(window.localStorage.getItem(PENDING));
    expect(pending.source).toBe("typed");
    expect(pending.text).toBe(input.value);
    expect(Date.now() - pending.at).toBeLessThan(5000);
    const [mode, trigger, source, options] = calls.modals[0];
    expect([mode, trigger.id, source]).toEqual(["register", "sendButton", "composer"]);
    expect(options.lead).toMatch(/once you’re logged in and have given consent/);
    expect(calls.events).toEqual([["app_guest_send", { source: "typed" }]]);
  });

  it("takes the mode along only when the guest chose one (H3)", () => {
    const unchosen = boot();
    unchosen.App.userSettings = { get: () => undefined };
    unchosen.input.value = "Question";
    unchosen.App.composerInvite.sendAsGuest();
    expect(JSON.parse(unchosen.window.localStorage.getItem(PENDING))).not.toHaveProperty("mode");
    const chose = boot();
    chose.App.userSettings = { get: name => (name === "run_mode" ? "consensus" : undefined) };
    chose.input.value = "Question";
    chose.App.composerInvite.sendAsGuest();
    expect(JSON.parse(chose.window.localStorage.getItem(PENDING)).mode).toBe("consensus");
  });

  it("remembers that the question was to begin a project, once", () => {
    const { App, input, window } = boot(), wish = () => JSON.parse(window.localStorage.getItem(PENDING)).project;
    input.value = "Plan three days in Lisbon";
    App.composerInvite.forProject();
    App.composerInvite.sendAsGuest();
    expect(wish()).toBe(true);
    App.composerInvite.sendAsGuest();
    expect(wish()).toBeUndefined();
  });

  it("only points to the field while it is empty", () => {
    const { App, input, document, calls } = boot();
    expect(App.composerInvite.sendAsGuest()).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(calls.modals).toEqual([]);
    expect(calls.drafts).toEqual([]);
  });
});

describe("the send after sign-in", () => {
  it("keeps indentation significant across sign-in, even between scheduling and sending", async () => {
    const text = "    print('2³')\n";
    const { App, input, window, calls } = boot({ guest: false, pending: { at: Date.now(), text } });
    input.value = text;
    App.composerInvite.afterAccessUpdate(true);
    input.value = text.trimStart();
    await tick(window);
    expect(calls.sends).toBe(0);
  });

  it("begins the project the question was meant for right before it goes out", async () => {
    const text = "Plan three days in Lisbon";
    const { App, input, window, calls } = boot({ guest: false, pending: { at: Date.now(), text, project: true } });
    const begun = [];
    App.chatProjects = { begin: words => begun.push([words, calls.sends]) };
    input.value = text;
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect([begun, calls.sends]).toEqual([[[text, 0]], 1]);
  });

  it("sends the waiting question once the session can run it, and only once", async () => {
    const { App, input, window, calls } = boot({ guest: false, pending: { at: Date.now() - 60000, source: "example" } });
    input.value = "Do I charge VAT?";
    App.composerInvite.afterAccessUpdate(false);
    await tick(window);
    expect(calls.sends).toBe(0);
    expect(window.localStorage.getItem(PENDING)).not.toBeNull();

    App.composerInvite.afterAccessUpdate(true);
    App.composerInvite.afterAccessUpdate(true);
    expect(window.localStorage.getItem(PENDING)).toBeNull();
    await tick(window);
    expect(calls.sends).toBe(1);
    expect(calls.sentText).toBe("Do I charge VAT?");
    expect(calls.ask).toEqual({ source: "example", after_login: true });
    expect(App.composerInvite.takeAskContext()).toEqual({ source: "typed" });
  });


  // A guest sees Agent; one who chose Consensus or Compare sends in that
  // mode, also into an account that kept another one. The choice is
  // made before the send waits for the session to be able to run it.
  it("runs the question in the mode the guest chose, and leaves an unchosen one to the account", async () => {
    const pending = { at: Date.now(), source: "typed", text: "Do I charge VAT?", mode: "consensus" };
    const { App, input, window, calls } = boot({ guest: false, pending });
    let preference = "agent";
    App.runMode = { preference: () => preference, set: vi.fn(mode => { preference = mode; return true; }) };
    input.value = "Do I charge VAT?";
    App.composerInvite.afterAccessUpdate(false);
    expect(App.runMode.set).toHaveBeenCalledWith("consensus", { source: "guest" });
    expect(window.localStorage.getItem(PENDING)).not.toBeNull();
    await tick(window);
    expect(calls.sends).toBe(0);
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect(calls.sends).toBe(1);
    expect(App.runMode.set).toHaveBeenCalledTimes(1);

    const unchosen = boot({ guest: false, pending: { at: Date.now(), source: "typed", text: "Question" } });
    unchosen.App.runMode = { preference: () => "consensus", set: vi.fn() };
    unchosen.input.value = "Question";
    unchosen.App.composerInvite.afterAccessUpdate(true);
    await tick(unchosen.window);
    expect(unchosen.App.runMode.set).not.toHaveBeenCalled();
    expect(unchosen.calls.sends).toBe(1);
    // A question that will not go out (a chat on screen) changes no mode.
    const elsewhere = boot({ guest: false, pending, basis: { chatId: "chat-1" } });
    elsewhere.App.runMode = { preference: () => "agent", set: vi.fn(() => true) };
    elsewhere.input.value = "Do I charge VAT?";
    elsewhere.App.composerInvite.afterAccessUpdate(true);
    expect(elsewhere.App.runMode.set).not.toHaveBeenCalled();
    // Still a guest (the login dialog is open): nothing changes yet.
    const waiting = boot({ pending });
    waiting.App.runMode = { preference: () => "agent", set: vi.fn() };
    waiting.App.composerInvite.afterAccessUpdate(false);
    expect(waiting.App.runMode.set).not.toHaveBeenCalled();
  });

  it("does not pass the mark on when the send stopped before its ask", async () => {
    const { App, input, window, calls } = boot({ guest: false, pending: { at: Date.now(), source: "typed" } });
    window.sendQuestion = async () => { calls.sends += 1; };
    input.value = "Refused by a limit";
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect(calls.sends).toBe(1);
    expect(App.composerInvite.takeAskContext()).toEqual({ source: "typed" });
  });

  it.each([
    ["an hour later", { at: Date.now() - 61 * 60000, source: "typed" }, null],
    ["into a chat on screen", { at: Date.now(), source: "typed" }, { chatId: "chat-1" }],
  ])("does not send %s, and forgets the wish", async (_label, pending, basis) => {
    const { App, input, window, calls } = boot({ guest: false, pending, basis });
    input.value = "Kept in the field";
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect(calls.sends).toBe(0);
    expect(input.value).toBe("Kept in the field");
    expect(window.localStorage.getItem(PENDING)).toBeNull();
  });

  it("sends only the text that was sent, never one typed or cut short after it", async () => {
    const { App, input, window, calls } = boot({ guest: false,
      pending: { at: Date.now(), source: "pasted", text: "A long pasted answer" } });
    input.value = "A long pasted";
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect(calls.sends).toBe(0);
    expect(input.value).toBe("A long pasted");
    expect(window.localStorage.getItem(PENDING)).toBeNull();
    expect(App.composerInvite.takeAskContext()).toEqual({ source: "typed" });
  });

  it("leaves the send to the tab in front", async () => {
    const pending = { at: Date.now(), source: "typed", text: "Question" };
    const { App, input, window, document, calls } = boot({ guest: false, pending });
    input.value = "Question";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect(calls.sends).toBe(0);
    expect(JSON.parse(window.localStorage.getItem(PENDING))).toEqual(pending);

    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect(calls.sends).toBe(1);
    expect(calls.sentText).toBe("Question");
  });

  it("waits for the fresh page while the sign-in reloads this one", async () => {
    const { App, input, window, calls } = boot({ guest: false, pending: { at: Date.now(), source: "typed" } });
    input.value = "Question";
    App.reloadingAfterSignIn = true;
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect(calls.sends).toBe(0);
    expect(window.localStorage.getItem(PENDING)).not.toBeNull();
  });
});

describe("a guest who wants to add files", () => {
  const FILES = "consensio.filesAfterLogin.v1";
  it("replaces the question's send, which stays in the field", async () => {
    const { App, input, window, calls } = boot();
    input.value = "What is in this file?";
    App.composerInvite.sendAsGuest();
    App.composerInvite.forgetPending(); // the dialog closed by hand
    expect(window.localStorage.getItem(PENDING)).toBeNull();
    App.composerInvite.sendAsGuest(); // the mail is on its way this time
    App.composerInvite.wantFiles("picker");
    App.composerInvite.signInOpened("attachments");
    expect(window.localStorage.getItem(PENDING)).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(FILES)).source).toBe("files");
    expect(calls.drafts.at(-1)).toBe("What is in this file?");
    App.composerInvite.signInOpened("composer");
    expect(window.localStorage.getItem(FILES)).toBeNull();
  });

  function back(wish, uid = "u") {
    const ctx = boot({ guest: false });
    ctx.window.localStorage.setItem(FILES, JSON.stringify(wish));
    ctx.window.auth = { currentUser: { uid } };
    ctx.App.toast = vi.fn(() => ({ cancel: vi.fn() }));
    ctx.document.body.insertAdjacentHTML("beforeend", '<button id="attachUploadOption"></button><button id="attachPhotosOption"></button>');
    const opened = vi.fn();
    ctx.document.getElementById("attachUploadOption").addEventListener("click", opened);
    ctx.input.value = "What is in this file?";
    return { ...ctx, opened };
  }

  it("is offered the chooser once after the sign-in and sends nothing", async () => {
    const { App, window, calls, opened } = back({ at: Date.now(), source: "files" });
    App.composerInvite.afterAccessUpdate(true);
    App.composerInvite.afterAccessUpdate(true);
    await tick(window);
    expect(App.toast).toHaveBeenCalledTimes(1);
    expect(opened).not.toHaveBeenCalled();
    App.toast.mock.calls[0][0].action.onAction();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(calls.sends).toBe(0);
  });

  it("opens nothing for another account, and offers nothing an hour later", () => {
    const { App, window, opened } = back({ at: Date.now(), source: "files" });
    App.composerInvite.afterAccessUpdate(true);
    window.auth.currentUser = { uid: "other" };
    App.toast.mock.calls[0][0].action.onAction();
    expect(opened).not.toHaveBeenCalled();
    const late = back({ at: Date.now() - 61 * 60000, source: "files" });
    late.App.composerInvite.afterAccessUpdate(true);
    expect(late.App.toast).not.toHaveBeenCalled();
  });
});

describe("example questions and the source of a question", () => {
  it("fill the field without sending and count as an example", () => {
    const { App, input, document, calls } = boot({ guest: false });
    const seen = vi.fn();
    input.addEventListener("input", seen);
    document.querySelector('[data-starter="check"]').click();
    expect(input.value).toBe("Check this AI answer:\n\n");
    expect(input.selectionStart).toBe(input.value.length);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(calls.sends).toBe(0);
    expect(calls.events).toEqual([["app_starter_used", { starter: "check", guest: false }]]);
    expect(App.composerInvite.takeAskContext()).toEqual({ source: "example" });
  });

  it("leave a locked field alone", () => {
    const { input, document, calls } = boot();
    input.disabled = true;
    document.querySelector('[data-starter="vat"]').click();
    expect(input.value).toBe("");
    expect(calls.events).toEqual([]);
  });

  it("call a long paste pasted and a short one typed", () => {
    const { App, input, window } = boot({ guest: false });
    const paste = text => {
      const event = new window.Event("paste", { bubbles: true });
      Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
      input.dispatchEvent(event);
    };
    paste("Is this right?");
    expect(App.composerInvite.takeAskContext()).toEqual({ source: "typed" });
    paste("An answer from another assistant. ".repeat(8));
    expect(App.composerInvite.takeAskContext()).toEqual({ source: "pasted" });
  });
});
