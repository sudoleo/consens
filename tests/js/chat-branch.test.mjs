import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

/** Continue in a new chat (chat-branch.js): its place in the row, the copy, its failure. */
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); };
const OWN = "pc_mac_c1";
// `own`: the open chat lives on the user's computer; `knows`: its program can copy chats.
function boot({ status = 201, native = false, own = false, knows = true, temporary = false } = {}) {
  let shown = own ? { chatId: OWN, bookmarkId: OWN } : { chatId: "main1", bookmarkId: "b1" };
  let chosen = 0;
  const app = loadScripts(["static/js/answer-copy.js", "static/js/chat-branch.js"], {
    body: `<section class="agent-answer"><div id="answer"></div><div class="agent-watch-pill-row"><button id="copy"></button><button id="share"></button></div></section>`,
    before(window) {
      window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      const data = status < 300 ? { chat_id: "c2", bookmark_meta: { id: "b2", chat_id: "c2" } } : { error: "This message is still being answered." };
      window.fetch = vi.fn(async () => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data) }));
      window.openBookmark = vi.fn(async id => { chosen += 1; shown = { chatId: id === "b2" ? "c2" : id, bookmarkId: id }; return true; });
      window.App = {
        nativeChat: native ? {} : null,
        runRegistry: { visible: () => null, getSelectedConversationIdentity: () => shown, intent: () => chosen, awaited: () => false, stay() {} },
        // As thread-history.js, where every turn stands.
        followup: { before: async node => { let one = node.previousElementSibling; while (one && !one.matches(".thread-history-turn[data-turn-id]")) one = one.previousElementSibling; return one; } },
        withRequestDeadline: operation => operation(new window.AbortController().signal),
        ...(own ? { connect: { chat: id => (id === OWN ? { device: "mac", chat: "c1" } : null), knows: () => knows, isTemporary: () => temporary, fetch: window.fetch },
          connectAccess: { like: vi.fn() }, connectSeveral: { undecided: turn => turn?.open === true }, agentChat: { anotherChat: vi.fn() } } : {}),
        composerDrafts: { land: vi.fn(({ text }) => { window.document.getElementById("questionInput").value = text; }) },
        bookmarkUi: { added: vi.fn() }, sideChat: { open: vi.fn() }, toast: vi.fn(), trackAppEvent: vi.fn(),
      };
    },
  });
  const answer = app.document.getElementById("answer");
  answer._copyPill = app.document.getElementById("copy");
  answer._sharePill = app.document.getElementById("share");
  return { ...app, answer, show: next => { shown = next; chosen += 1; }, choose: () => { chosen += 1; } };
}

describe("Continue in a new chat (chat-branch.js)", () => {
  it("stands last in the answer's row, once, and leaves with it", () => {
    const { window, answer, document } = boot();
    const row = document.querySelector(".agent-watch-pill-row");
    window.App.chatBranch.button(answer, { turnId: "t1", eligible: true });
    window.App.chatBranch.button(answer, { turnId: "t1", eligible: true });
    expect([...row.children].map(node => node.id || node.className)).toEqual(["copy", "share", "consensus-share-pill agent-branch-pill"]);
    // The row became the evidence row's: the pill goes with Copy.
    const review = document.createElement("section");
    review.append(answer._copyPill, answer._sharePill);
    row.after(review);
    window.App.chatBranch.button(answer, { turnId: "t1", eligible: true });
    expect(review.lastElementChild).toBe(answer._branchPill);
    expect(row.isConnected).toBe(false);
    window.App.chatBranch.button(answer, {});
    expect(document.querySelector(".agent-branch-pill")).toBeNull();
  });

  it("copies up to its answer and opens the new chat", async () => {
    const { window, answer } = boot();
    window.App.chatBranch.button(answer, { turnId: "t1", eligible: true });
    answer._branchPill.click();
    answer._branchPill.click();
    await settle();
    expect(window.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = window.fetch.mock.calls[0];
    expect(url).toBe("/agent/chats/main1/branch");
    expect(JSON.parse(options.body)).toEqual({ turn_id: "t1", bookmark_id: "b1" });
    expect(window.App.bookmarkUi.added).toHaveBeenCalledWith({ id: "b2", chat_id: "c2" });
    expect(window.openBookmark).toHaveBeenCalledWith("b2");
    expect(answer._branchPill.disabled).toBe(false);
  });

  it.each([false, true])("respects a later chat choice (back at the original: %s)", async back => {
    const { window, answer, show } = boot();
    window.App.chatBranch.button(answer, { turnId: "t1", eligible: true });
    answer._branchPill.click();
    show({ chatId: "other", bookmarkId: "b9" });
    if (back) show({ chatId: "main1", bookmarkId: "b1" });
    await settle();
    expect(window.App.bookmarkUi.added).toHaveBeenCalled();
    expect(window.openBookmark).not.toHaveBeenCalled();
  });

  it("shares a copy only within one login, even after returning to the same account", async () => {
    const { window } = boot();
    const { App } = window;
    App.authState = { generation: 1 };
    const start = () => App.chatBranch.start({ chatId: "main1", turnId: "t1" });
    let finish;
    window.fetch.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ok: true, json: async () => ({ bookmark_meta: { id: "old" } }) });
    }));
    const first = start();
    expect(start()).toBe(first);
    await vi.waitFor(() => expect(finish).toBeDefined());
    App.authState.generation += 2;
    const second = start();
    finish();
    await Promise.all([first, second]);
    expect(window.fetch).toHaveBeenCalledTimes(2);
    expect(App.bookmarkUi.added.mock.calls).toEqual([[{ id: "b2", chat_id: "c2" }]]);
    expect(window.openBookmark.mock.calls).toEqual([["b2"]]);
  });

  it("never dispatches to the computer after a change of account during authentication", async () => {
    const { window } = boot({ own: true });
    const copy = window.App.chatBranch.start({ chatId: OWN, turnId: "t1" });
    window.auth.currentUser = { uid: "other" };
    await copy;
    expect(window.App.connect.fetch).not.toHaveBeenCalled();
    expect(window.App.bookmarkUi.added).not.toHaveBeenCalled();
  });

  it("ignores a late error in another session", async () => {
    const { window, answer } = boot({ status: 409 });
    window.App.chatBranch.button(answer, { turnId: "t1", eligible: true });
    answer._branchPill.click();
    await Promise.resolve();
    window.auth.currentUser = { uid: "other" };
    await settle();
    expect(window.App.toast).not.toHaveBeenCalled();
    expect(answer._branchPill.disabled).toBe(false);
  });

  it("says why it failed and can be tried again", async () => {
    const { window, answer } = boot({ status: 409 });
    window.App.chatBranch.button(answer, { turnId: "t1", eligible: true });
    answer._branchPill.click();
    await settle();
    expect(window.App.toast).toHaveBeenCalledWith({ message: "This message is still being answered.", tone: "error" });
    expect(answer._branchPill.disabled).toBe(false);
  });

  it("brings the side question to the iPhone app's row, whose top bar is native", () => {
    const { window, answer } = boot({ native: true });
    window.App.chatBranch.button(answer, { turnId: "t1", eligible: true });
    answer._sidePill.click();
    expect(window.App.sideChat.open).toHaveBeenCalled();
  });

  // The answers after an earlier question rest on it: it goes on in a copy.
  it("puts an earlier question back into the field of a chat that ends before it", async () => {
    const { window, document } = boot();
    document.body.insertAdjacentHTML("beforeend", `<button id="newRunButton"></button><textarea id="questionInput"></textarea>
      <article class="thread-history-turn" data-turn-id="t1"><div class="thread-history-question"><div class="thread-ask-bubble"><p data-question="First?"></p></div></div></article>
      <p class="day"></p>
      <article class="thread-history-turn" data-turn-id="t2"><div class="thread-history-question"><div class="thread-ask-bubble"><p data-question="Second?"></p></div></div></article>`);
    const bubbles = [...document.querySelectorAll(".thread-ask-bubble")];
    const fresh = vi.fn();
    document.getElementById("newRunButton").addEventListener("click", fresh);
    bubbles.forEach(bubble => { window.App.chatBranch.pencil(bubble); window.App.chatBranch.pencil(bubble); });
    expect(document.querySelectorAll(".thread-ask-edit")).toHaveLength(2);
    bubbles[1].querySelector("button").click();
    await settle();
    expect(JSON.parse(window.fetch.mock.calls[0][1].body).turn_id).toBe("t1");
    expect(window.openBookmark).toHaveBeenCalledWith("b2");
    expect(document.getElementById("questionInput").value).toBe("Second?");
    // Nothing stands before the first one: a new chat is enough.
    bubbles[0].querySelector("button").click();
    await settle();
    expect(window.fetch).toHaveBeenCalledTimes(1);
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(document.getElementById("questionInput").value).toBe("First?");
  });

  it.each([true, false])("a dictated question is dictated in the field again: %s", async dictated => {
    const { window, document } = boot();
    document.body.insertAdjacentHTML("beforeend", `<button id="newRunButton"></button><textarea id="questionInput"></textarea>
      <article class="thread-history-turn" data-turn-id="t1"><div class="thread-ask-bubble"><p data-question="Read the male"></p></div></article>`);
    const bubble = document.querySelector(".thread-ask-bubble");
    window.App.chatBranch.pencil(bubble, dictated);
    await window.App.chatBranch.edit(bubble);
    const field = document.getElementById("questionInput");
    expect(field.value).toBe("Read the male");
    expect(window.App.composerDrafts.land).toHaveBeenCalledWith(expect.objectContaining({ text: "Read the male", spoken: dictated ? ["Read the male"] : undefined }));
  });

  const EARLIER = `<textarea id="questionInput">draft</textarea>
      <article class="thread-history-turn" data-turn-id="t1"></article>
      <article class="thread-history-turn" data-turn-id="t2"><div class="thread-ask-bubble"><p data-question="Second?"></p></div></article>`;
  it("never puts a previous account's question into a new account's chat", async () => {
    const { window, document } = boot();
    document.body.insertAdjacentHTML("beforeend", EARLIER);
    const editing = window.App.chatBranch.edit(document.querySelector(".thread-ask-bubble"));
    window.auth.currentUser = { uid: "other", getIdToken: async () => "other" };
    await editing;
    expect(window.fetch).not.toHaveBeenCalled();
    expect(document.getElementById("questionInput").value).toBe("draft");
  });

  it("does not fill the copy when the same account signs back in while it opens", async () => {
    const { window, document } = boot();
    document.body.insertAdjacentHTML("beforeend", EARLIER);
    window.App.authState = { generation: 1 };
    const open = window.openBookmark;
    window.openBookmark = async id => {
      const shown = await open(id);
      window.App.authState.generation += 2;
      return shown;
    };
    await window.App.chatBranch.edit(document.querySelector(".thread-ask-bubble"));
    expect(open).toHaveBeenCalledWith("b2");
    expect(document.getElementById("questionInput").value).toBe("draft");
    expect(window.App.toast).not.toHaveBeenCalled();
  });

  it("leaves the field to the chat chosen while the copy still loads", async () => {
    const { window, document, show } = boot();
    document.body.insertAdjacentHTML("beforeend", EARLIER);
    let late;
    window.openBookmark = vi.fn(() => new Promise(resolve => { late = resolve; }));
    const editing = window.App.chatBranch.edit(document.querySelector(".thread-ask-bubble"));
    await settle();
    show({ chatId: "other", bookmarkId: "b9" });
    late(undefined);
    await editing;
    expect(document.getElementById("questionInput").value).toBe("draft");
    expect(window.App.toast).not.toHaveBeenCalled();
  });

  it("opens no copy when a chat is still asked for meanwhile", async () => {
    const { window, document, choose } = boot();
    document.body.insertAdjacentHTML("beforeend", EARLIER);
    const editing = window.App.chatBranch.edit(document.querySelector(".thread-ask-bubble"));
    choose();
    await editing;
    expect(window.openBookmark).not.toHaveBeenCalled();
    expect(document.getElementById("questionInput").value).toBe("draft");
  });

  it("leaves Watches open when they were opened while the server copied", async () => {
    const { window, document } = boot();
    document.body.insertAdjacentHTML("beforeend", EARLIER);
    const editing = window.App.chatBranch.edit(document.querySelector(".thread-ask-bubble"));
    document.body.classList.add("is-watch-view");
    await editing;
    expect(window.openBookmark).not.toHaveBeenCalled();
    expect(document.getElementById("questionInput").value).toBe("draft");
  });

  it("leaves the field alone when the copy cannot be opened", async () => {
    const { window, document } = boot();
    document.body.insertAdjacentHTML("beforeend", EARLIER);
    window.openBookmark = vi.fn(async () => false);
    await window.App.chatBranch.edit(document.querySelector(".thread-ask-bubble"));
    expect(document.getElementById("questionInput").value).toBe("draft");
  });

  it("leaves the field alone when the copy fails", async () => {
    const { window, document } = boot({ status: 409 });
    document.body.insertAdjacentHTML("beforeend", EARLIER);
    await window.App.chatBranch.edit(document.querySelector(".thread-ask-bubble"));
    expect(document.getElementById("questionInput").value).toBe("draft");
    expect(window.App.toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "error" }));
  });
});

describe("a chat on the user's own computer", () => {
  it("is copied there from every answer that stands", async () => {
    const { window, answer } = boot({ own: true });
    const { chatBranch, connect } = window.App;
    expect([chatBranch.copies(OWN, {}), chatBranch.copies(OWN, { open: true }), chatBranch.copies("main1", { open: true })]).toEqual([true, false, true]);
    chatBranch.button(answer, { turnId: "t1", eligible: true });
    answer._branchPill.click();
    await settle();
    expect(connect.fetch.mock.calls[0][0]).toBe(`/agent/chats/${OWN}/branch`);
    expect(window.openBookmark).toHaveBeenCalledWith("b2");
    // Nobody keeps older versions of the files: said where it could surprise.
    expect(window.App.toast).toHaveBeenCalledWith({ message: "New chat from here. Files on your computer stay as they are now." });
  });

  it("is not where the program is older or the chat is temporary", () => {
    expect(boot({ own: true, knows: false }).window.App.chatBranch.copies(OWN, {})).toBe(false);
    expect(boot({ own: true, temporary: true }).window.App.chatBranch.copies(OWN, {})).toBe(false);
  });

  it("begins anew on the same computer for its first question, with no more access than it had", async () => {
    const { window, document } = boot({ own: true });
    document.body.insertAdjacentHTML("beforeend", `<textarea id="questionInput"></textarea>
      <article class="thread-history-turn" data-turn-id="t1"><div class="thread-ask-bubble"><p data-question="First?"></p></div></article>`);
    await window.App.chatBranch.edit(document.querySelector(".thread-ask-bubble"));
    expect(window.App.agentChat.anotherChat).toHaveBeenCalledWith("First?");
    expect(window.App.connectAccess.like).toHaveBeenCalledWith(OWN);
    expect(window.fetch).not.toHaveBeenCalled();
  });
});

it("does not treat a simultaneous keep as the copy of another answer", async () => {
  const { window } = boot();
  const start = window.App.chatBranch.start;
  await Promise.all([start({ chatId: "main1", turnId: "t1" }), start({ chatId: "side1", kept: true })]);
  expect(window.fetch.mock.calls.map(([url]) => url)).toEqual(["/agent/chats/main1/branch", "/agent/chats/side1/branch"]);
});
