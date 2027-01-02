/**
 * What came of a message in a project chat, under its answer
 * (static/js/order-tasks.js, docs/connect.md "Koordinierender Chat").
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16);
const chat = (number) => `pc_${MAC}_${String(number).padStart(32, "0")}`;
const MAIN = chat(9);

// The answer stands in a chat that went on: the answers after it, each to results of the chats named (or to words of
// the person, null), the last one in the place of the newest answer.
const THREAD = (later) => `<article class="thread-history-turn" data-turn-id="t1"><div class="thread-history-question"></div><div class="thread-history-answer answer"><div id="body">Four chats are at work.</div><div id="actions"></div></div></article>
  ${later.slice(0, -1).map((_, index) => `<article class="thread-history-turn" data-turn-id="l${index}"><div class="thread-history-question"><div class="thread-watch-run"></div></div><div class="thread-history-answer"></div></article>`).join("")}
  <div id="threadAsk"><div class="thread-watch-run"></div></div>`;

function boot({ items = [], live = [], device = {}, pending = false, keep = null, later = null, top = () => 100 } = {}) {
  const state = { live, pending, heard: true, changed: null };
  const calls = { open: vi.fn(), keep: vi.fn(() => keep), tile: vi.fn() };
  const { window, document } = loadScripts(["static/js/app-core.js", "static/js/task-rows.js", "static/js/order-tasks.js"], {
    body: later ? THREAD(later) : '<div class="answer"><div id="body">Four chats are at work.</div><div id="actions"></div></div>',
    before(win) {
      win.bookmarksData = items;
      win.openBookmark = calls.open;
      win.App = {
        connect: { PROVIDERS: {}, chat: (id) => ({ device: MAC, chat: id }), devices: () => [{ id: MAC, online: true, ...device }], subscribe() {} },
        connectTasks: { get: (id) => state.live.find((task) => task.id === id) || null, heard: () => state.heard, canResume: () => false, stop: vi.fn(), subscribe(listener) { state.changed = listener; } },
        streamReveal: { pending: () => state.pending }, chatScroll: { preserveAbove: calls.keep },
        agentWorkspace: { pictureTile: calls.tile },
      };
      calls.tile.mockImplementation((id, picture, among) => {
        const tile = Object.assign(win.document.createElement("figure"), { className: "agent-vm-picture", _picture: { fileId: picture.id }, _among: among });
        tile.dataset.of = id;
        return tile;
      });
    },
  });
  later?.forEach((ids, index) => { (index === later.length - 1 ? document.getElementById("threadAsk") : document.querySelector(`[data-turn-id="l${index}"] > .thread-history-question`))._letters = ids?.map((id) => ({ id, state: "completed" })); });
  for (const node of document.querySelectorAll(".thread-history-turn")) node.getBoundingClientRect = () => ({ top: top(node), bottom: top(node) + 100, height: 100 });
  const body = document.getElementById("body");
  const under = (turn) => window.App.orderTasks.under(body, turn);
  // As it is read below the answer, and what stands below that.
  const read = () => {
    const node = document.querySelector(".order-tasks"), line = node?.querySelector(".tasks-count"), open = line?.getAttribute("aria-expanded") === "true";
    return node && [`${open ? "v" : ">"} ${line.querySelector(".tasks-count-words").textContent}`,
      ...(open ? [...node.querySelectorAll(".tasks-row")].map((row) => `${row.querySelector(".tasks-name").textContent}: ${row.querySelector(".tasks-time").textContent}`) : [])];
  };
  const hidden = () => [...document.querySelectorAll(".thread-history-turn[data-order-folded]")].map((node) => node.dataset.turnId);
  // Of which answer the line above it is hidden, while the answer stands.
  const silent = () => [...document.querySelectorAll(".thread-watch-run[data-order-folded]")].map((node) => node.closest("[data-turn-id], #threadAsk")).map((node) => node.dataset.turnId || node.id);
  // What stands closer to what follows, now that nothing is in between.
  const close = () => [...document.querySelectorAll("[data-order-close]")].map((node) => node.dataset.turnId || node.id || node.parentElement.dataset.turnId);
  return { window, document, body, state, calls, under, read, hidden, silent, close, fold: () => document.querySelector(".tasks-count").click(), sign: () => document.querySelector(".tasks-count-sign").dataset.look };
}
const task = (number, serves, state, more = {}) => ({ id: chat(number), title: `Chat ${number}`, task: { by: MAIN, serves, begun: `2026-12-28T10:0${number}:00Z`, state, code: "", ...more } });
const click = (button) => button.dispatchEvent(new button.ownerDocument.defaultView.MouseEvent("click", { bubbles: true }));
const now = (number, state, more = {}) => ({ id: chat(number), title: `Chat ${number}`, state, plan: "", since: 1, ended: 0, ...more });
const turn = (more = {}) => ({ id: "t1", plan_chat: MAIN, status: "completed", ...more });

afterEach(() => new Promise((resolve) => setTimeout(resolve)));

describe("the tasks of an order", () => {
  it("are one line under the answer, which opens to them in the order they were begun, each with its word", () => {
    const { under, read, fold, sign, document, calls } = boot({ items: [task(3, ["t1"], "running"), task(1, ["t1"], "done"), task(2, ["t0", "t1"], "running"), task(4, ["t0"], "done"), { id: chat(5), title: "One's own" }],
      live: [now(2, "asking"), now(3, "running")] });
    under(turn());
    // What needs the person is a card over the field (order-asks.js), and no work.
    expect([read(), sign(), document.querySelector(".order-rows").hidden]).toEqual([["> Working on 1 thing"], "works", true]);
    expect([...document.querySelector(".answer").children].map((node) => node.id || node.className)).toEqual(["body", "order-tasks", "actions"]);
    fold();
    expect([read(), document.querySelector(".order-rows").hidden]).toEqual([["v Working on 1 thing", "Chat 1: Done", "Chat 2: Needs you", "Chat 3: Working"], false]);
    document.querySelectorAll(".order-tasks .tasks-open")[1].click();
    expect(calls.open).toHaveBeenCalledWith(chat(2));
  });

  it("stand open by themselves while changes of one wait for the person, with one click to them, and close once nothing waits", async () => {
    const items = [task(1, ["t1"], "done", { left: true }), task(2, ["t1"], "done")], { under, read, sign, fold, state, window, document } = boot({ items });
    window.App.connectPanel = { openChanges: vi.fn() };
    under(turn());
    expect([read(), sign()]).toEqual([["v 2 things done, changes waiting", "Chat 1: Done", "Chat 2: Done"], "needs"]);
    const buttons = () => [...document.querySelectorAll(".tasks-row > .task-changes")];
    expect(buttons().map((button) => [button.textContent, button.getAttribute("aria-label")])).toEqual([["Changes waiting", "Changes waiting: Chat 1"]]);
    click(buttons()[0]);
    expect(window.App.connectPanel.openChanges).toHaveBeenCalledWith(chat(1));
    // The person can close it all the same.
    fold();
    expect(read()).toEqual(["> 2 things done, changes waiting"]);
    fold();
    fold();
    delete items[0].task.left;
    state.changed();
    await vi.waitFor(() => expect([read(), sign(), buttons()]).toEqual([["> 2 things done"], "done", []]));
  });

  it("have the way there in their own chat as well, under its last answer, and take it to no other chat", async () => {
    const items = [task(1, ["t1"], "done", { left: true })], { document, state, window } = boot({ items });
    window.App.connectPanel = { openChanges: vi.fn() };
    const body = document.getElementById("body"), button = () => document.querySelector(".answer > .task-changes");
    body.id = "agentAnswerBody";
    // As connect-access.js calls it for each answer that comes onto the page.
    const shows = (of) => { body._changesOf = of; window.App.orderTasks.under(body, of); };
    shows({ id: "a1", status: "completed", plan_chat: chat(1) });
    await vi.waitFor(() => expect(body.nextSibling).toBe(button()));
    expect(button().getAttribute("aria-label")).toBe("Changes waiting: Chat 1");
    click(button());
    expect(window.App.connectPanel.openChanges).toHaveBeenCalledWith(chat(1));
    body._changesOf = { id: "b1", status: "completed", plan_chat: chat(9) };
    state.changed();
    await vi.waitFor(() => expect(button()).toBeNull());
    shows({ id: "a1", status: "completed", plan_chat: chat(1) });
    await vi.waitFor(() => expect(button()).not.toBeNull());
    delete items[0].task.left;
    state.changed();
    await vi.waitFor(() => expect(button()).toBeNull());
  });

  it("have the way there at the line that says one of them is done as well, and only while it waits", async () => {
    const items = [task(1, ["t1"], "done", { left: true }), task(2, ["t1"], "done")], { document, state } = boot({ items });
    const letters = items.map(({ id, title }) => Object.assign(document.createElement("details"), { className: "chat-letter", _chat: { id, title, state: "done" } }));
    document.body.append(...letters);
    state.changed();
    await vi.waitFor(() => expect(letters[0].nextSibling.getAttribute("aria-label")).toBe("Changes waiting: Chat 1"));
    expect(document.querySelectorAll(".task-changes")).toHaveLength(1);
    // At work again it says so, and not that something waits.
    state.live = [now(1, "running")];
    state.changed();
    await vi.waitFor(() => expect(document.querySelectorAll(".task-changes")).toHaveLength(0));
  });

  it.each([[["running", "running", "done"], "Working on 2 things", "works"], [["running", "queued"], "Working on 2 things", "works"], [["queued"], "1 thing waiting", "waits"], [["later", "queued", "asking"], "2 things waiting", "waits"],
    [["asking", "done"], "1 thing needs you", "needs"], [["done"], "1 thing done", "done"], [["done", "done"], "2 things done", "done"], [["done", "failed"], "1 of 2 done", "fails"], [["failed"], "Failed", "fails"], [["stopped"], "Stopped", "stopped"]])("%s say in one line: %s", (states, words, look) => {
    const { under, read, sign } = boot({ items: states.map((how, index) => task(index + 1, ["t1"], how)), live: states.map((how, index) => now(index + 1, how)) });
    under(turn());
    expect([read(), sign()]).toEqual([[`> ${words}`], look]);
  });

  it("have a sign before the name, and a word where there is something to do or to know", () => {
    const { under, document, state, fold } = boot({ items: ["running", "done", "failed", "stopped"].map((how, index) => task(index + 1, ["t1"], how)), live: [now(1, "running")] });
    under(turn());
    fold();
    const signs = () => [...document.querySelectorAll(".tasks-row")].map((row) => [row.dataset.look, row.querySelector(".tasks-sign").children.length, row.querySelector(".tasks-time").classList.contains("is-silent")]);
    expect(signs()).toEqual([["works", 1, true], ["done", 1, true], ["fails", 1, false], ["stopped", 1, false]]);
    expect([document.querySelector(".tasks-section").classList.contains("is-signed"), document.querySelectorAll(".tasks-sign > .spinner").length, document.querySelectorAll(".tasks-sign svg").length]).toEqual([true, 1, 1]);
    state.live = [now(1, "asking")];
    under(turn());
    expect([signs()[0], document.querySelector(".tasks-time").textContent]).toEqual([["needs", 1, false], "Needs you"]);
  });

  it("stay open or folded as somebody wanted it, whatever becomes of them", () => {
    const { under, read, state, fold } = boot({ items: [task(1, ["t1"], "running"), task(2, ["t1"], "done")], live: [now(1, "running")] });
    under(turn());
    fold();
    expect(read()).toEqual(["v Working on 1 thing", "Chat 1: Working", "Chat 2: Done"]);
    state.live = [now(1, "done")];
    under(turn());
    expect(read()).toEqual(["v 2 things done", "Chat 1: Done", "Chat 2: Done"]);
    // Also when the page writes the answer anew.
    under(null);
    under(turn());
    expect(read()).toEqual(["v 2 things done", "Chat 1: Done", "Chat 2: Done"]);
    fold();
    expect(read()).toEqual(["> 2 things done"]);
    // One goes on after all.
    state.live = [now(1, "running")];
    under(turn());
    expect(read()).toEqual(["> Working on 1 thing"]);
  });

  it("load their pictures only for somebody who looks at them", () => {
    const { under, fold, calls } = boot({ items: [task(1, ["t1"], "done", { pictures: [{ id: "f_1", width: 4, height: 3, title: "" }] })] });
    under(turn());
    expect(calls.tile).not.toHaveBeenCalled();
    fold();
    expect(calls.tile).toHaveBeenCalledTimes(1);
  });

  it("fold with them the answers to their results but the last, and nothing the person asked", () => {
    const later = [[chat(1)], null, [chat(2)], [chat(1), chat(2)]];
    const { under, hidden, silent, close, fold } = boot({ items: [task(1, ["t1"], "done"), task(2, ["t1"], "done")], later });
    under(turn());
    expect(close()).toEqual(["threadAsk"]);
    // The one that stays needs no line that says one of them is done.
    expect([hidden(), silent()]).toEqual([["l0", "l2"], ["threadAsk"]]);
    fold();
    expect([hidden(), silent(), close()]).toEqual([[], [], []]);
    fold();
    expect(hidden()).toEqual(["l0", "l2"]);
  });

  it("leave the last answer to a result standing where the person went on asking, and one that broke off", () => {
    const items = [task(1, ["t1"], "done"), task(2, ["t1"], "done")];
    const one = boot({ items, later: [[chat(1)], [chat(2)], null] });
    one.under(turn());
    expect([one.hidden(), one.silent(), one.close()]).toEqual([["l0"], ["l1"], ["t1", "l1"]]);
    one.fold();
    expect(one.close()).toEqual([]);
    const two = boot({ items, later: [[chat(1)], [chat(2)], [chat(2)]] });
    two.document.querySelector('[data-turn-id="l0"] > .thread-history-answer').innerHTML = '<p class="agent-review-note"></p>';
    two.under(turn());
    expect(two.hidden()).toEqual(["l1"]);
    // So does one that the person wrote into, and one with tasks of its own.
    const four = boot({ items, later: [[chat(1)], [chat(2)], [chat(2)]] });
    four.document.querySelector('[data-turn-id="l0"] > .thread-history-question')._spoken = true;
    four.under(turn());
    expect(four.hidden()).toEqual(["l1"]);
    const five = boot({ items: [...items, task(3, ["l1"], "running")], live: [now(3, "running")], later: [[chat(1)], [chat(2)], [chat(2)]] });
    five.window.App.orderTasks.under(five.document.querySelector('[data-turn-id="l1"] > .thread-history-answer').appendChild(five.document.createElement("div")), turn({ id: "l1" }));
    five.under(turn());
    expect(five.hidden()).toEqual(["l0"]);
    // Results of an order that is still at work, or of another one, stay.
    const three = boot({ items: [...items, task(3, ["t0"], "done")], later: [[chat(3)], [chat(1)], [chat(2)]] });
    three.under(turn());
    expect(three.hidden()).toEqual(["l1"]);
  });

  it("do not fold away what is being read, but once it is out of the way", async () => {
    let at = 100;
    const items = [task(1, ["t1"], "running"), task(2, ["t1"], "done")], state = { top: (node) => (node.dataset.turnId === "l0" ? at : 400) };
    const { under, hidden, read, window, state: page } = boot({ items, live: [now(1, "running")], later: [[chat(2)], [chat(1)]], top: state.top });
    under(turn());
    at = -50;
    page.live = [now(1, "done")];
    under(turn());
    expect([hidden(), read()]).toEqual([[], ["> 2 things done"]]);
    at = 20;
    window.dispatchEvent(new window.Event("scroll"));
    await vi.waitFor(() => expect(hidden()).toEqual(["l0"]));
  });

  it("finish folding when a line on the way was drawn anew meanwhile", async () => {
    const { window, document, under, hidden, fold } = boot({ items: [task(1, ["t1"], "done"), task(2, ["t1"], "done")], later: [[chat(1)], [chat(2)]] });
    under(turn());
    fold();
    const run = { finished: Promise.resolve(), cancel: vi.fn() };
    window.Element.prototype.animate = () => run;
    fold();
    document.querySelector("#threadAsk > .thread-watch-run").remove();
    await vi.waitFor(() => expect(run.cancel).toHaveBeenCalled());
    expect(hidden()).toEqual(["l0"]);
  });

  it("show an answer that was folded away to whoever looks for it", () => {
    const { under, hidden, read, window, document, fold } = boot({ items: [task(1, ["t1"], "done"), task(2, ["t1"], "done")], later: [[chat(1)], [chat(2)]] });
    under(turn());
    window.App.orderTasks.reveal(document.querySelector('[data-turn-id="t1"]'));
    expect(hidden()).toEqual(["l0"]);
    window.App.orderTasks.reveal(document.querySelector('[data-turn-id="l0"]'));
    expect([hidden(), read()[0]]).toEqual([[], "v 2 things done"]);
    fold();
    window.App.orderTasks.reveal(document.querySelector("#threadAsk > .thread-watch-run"));
    expect([hidden(), read()[0]]).toEqual([[], "v 2 things done"]);
  });

  it("show the newest two of a task's pictures below its line, and page through all of them", () => {
    const pictures = [1, 2, 3, 4].map((number) => ({ id: `f_${number}`, width: 400, height: 300, title: number === 4 ? "The cart" : "" }));
    const { under, document, window, calls, fold } = boot({ items: [task(1, ["t1"], "running", { pictures: pictures.slice(0, 1) }), task(2, ["t1"], "running")], live: [now(1, "running"), now(2, "running")] });
    under(turn());
    fold();
    const tiles = () => [...document.querySelectorAll(".task-pictures > *")].map((tile) => `${tile._picture.fileId}${tile.hasAttribute("data-row-more") ? ` ${tile.style.getPropertyValue("--row-more")}` : ""}`);
    expect([tiles(), document.querySelectorAll(".task-pictures").length]).toEqual([["f_1"], 1]);
    const first = document.querySelector(".task-pictures > *");
    window.bookmarksData[0].task.pictures = pictures.slice(0, 2);
    under(turn());
    expect(tiles()).toEqual(["f_1", "f_2"]);
    // The one that was there is not loaded anew.
    expect([document.querySelector(".task-pictures > *") === first, calls.tile.mock.calls.length]).toEqual([true, 2]);
    window.bookmarksData[0].task.pictures = pictures;
    under(turn());
    expect(tiles()).toEqual(["f_3", 'f_4 "+2"']);
    const { gallery, index } = document.querySelector(".task-pictures > :last-child")._among("f_4");
    expect([gallery.map((one) => one.title), index]).toEqual([["Chat 1", "Chat 1", "Chat 1", "The cart"], 3]);
    expect(document.querySelector(".task-pictures > *").dataset.of).toBe(chat(1));
    // The older ones have no tile, and are loaded from that chat as well.
    expect(calls.tile.mock.calls.at(-1)[3].map((one) => one.id)).toEqual(["f_1", "f_2", "f_3", "f_4"]);
  });

  it("stay where a chat was put away, and go with one that was deleted", async () => {
    const { under, read, window, fold } = boot({ items: [task(1, ["t1"], "failed"), task(2, ["t1"], "done")] });
    under(turn());
    fold();
    window.bookmarksData.length = 0;
    under(turn());
    expect(read()).toEqual(["v 1 of 2 done", "Chat 1: Failed", "Chat 2: Done"]);
    window.dispatchEvent(new window.CustomEvent("consensio:chat-forgotten", { detail: { id: chat(1) } }));
    await vi.waitFor(() => expect(read()).toEqual(["v 1 thing done", "Chat 2: Done"]));
  });

  it("are known from the answer where the list of chats does not reach that far back", () => {
    const { under, read, fold } = boot({ items: [task(2, ["t1"], "running")], live: [now(2, "running")] });
    under(turn({ tasks: [{ ...task(1, ["t1"], "failed", { code: "limit_reached" }) }, { ...task(2, ["t1"], "done"), title: "Before it was renamed" }, task(3, ["t1"], "stopped")] }));
    fold();
    expect(read()).toEqual(["v Working on 1 thing", "Chat 1: Limit reached", "Chat 2: Working", "Chat 3: Stopped"]);
  });

  it("go on where they stand, and one that a later answer began comes in at the end", async () => {
    const { under, read, state, window, document, calls, fold } = boot({ items: [task(1, ["t1"], "running")], live: [now(1, "running")] });
    under(turn());
    fold();
    const row = document.querySelector(".tasks-row");
    state.live = [now(1, "done"), now(2, "running")];
    window.bookmarksData.unshift(task(2, ["t1"], "running"));
    state.changed({ steps: [chat(1)] });
    expect(read()).toEqual(["v Working on 1 thing", "Chat 1: Working"]);
    state.changed({});
    await vi.waitFor(() => expect(read()).toEqual(["v Working on 1 thing", "Chat 1: Done", "Chat 2: Working"]));
    expect(document.querySelector(".tasks-row")).toBe(row);
    expect(calls.keep).toHaveBeenCalled();
  });

  it("move nothing that is being read further down", () => {
    const restore = vi.fn();
    const { under, state, window, document, fold } = boot({ items: [task(1, ["t1"], "running")], live: [now(1, "running")], keep: restore });
    under(turn());
    fold();
    restore.mockClear();
    const moves = document.querySelector(".order-tasks").animate = vi.fn();
    window.bookmarksData.unshift(task(2, ["t1"], "running"));
    under(turn());
    // Its rows, and all of it.
    expect([restore.mock.calls.length > 0, moves.mock.calls.length, state.live.length]).toEqual([true, 0, 1]);
  });

  it("wait for the answer's last words, and go with it", () => {
    const { under, read, state, document } = boot({ items: [task(1, ["t1"], "done")], pending: true });
    under(turn({ status: "pending" }));
    under(turn());
    expect(read()).toBeNull();
    state.pending = false;
    under(turn());
    expect(read()).toEqual(["> 1 thing done"]);
    under(turn({ id: "t2" }));
    expect(read()).toBeNull();
    under(turn());
    under(null);
    expect(document.querySelector(".order-tasks")).toBeNull();
  });

  it("claim nothing of a computer that is away", () => {
    const { under, read, fold } = boot({ items: [task(1, ["t1"], "running"), task(2, ["t1"], "done")], device: { online: false } });
    under(turn());
    expect(read()).toEqual(["> 1 of 2 done"]);
    fold();
    expect(read()).toEqual(["v 1 of 2 done", "Chat 1: ", "Chat 2: Done"]);
  });

  it("are at work until the computer has said what it does", () => {
    const { under, read, state } = boot({ items: [task(1, ["t1"], "running")] });
    state.heard = false;
    under(turn());
    expect(read()).toEqual(["> Working on 1 thing"]);
    state.heard = true;
    under(turn());
    expect(read()).toEqual(["> 0 of 1 done"]);
  });
});
