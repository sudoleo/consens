/**
 * The panel tracks what the chosen answer changed until it is in the
 * project (static/js/connect-several.js, docs/connect.md "Kopien eines Projekts").
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16);
const [TAKEN, OTHER] = ["a", "b"].map((letter) => letter.repeat(32));
const CHAT = `pc_${MAC}_${"c".repeat(32)}`;
const chosen = (more = {}) => ({ id: "one", status: "completed", plan_chat: CHAT, created_at: "2026-12-22T10:00:00.000Z", agent_settings: { picked: TAKEN, several: [] },
  agent_activity: [{ name: "ask_several", helpers: [{ id: TAKEN, label: "Opus", copy: true }, { id: OTHER, label: "GPT", copy: true }] }], ...more });
const later = (second, more = {}) => ({ id: `later-${second}`, status: "completed", plan_chat: CHAT, created_at: `2026-12-22T10:00:0${second}.000Z`, agent_settings: {}, agent_activity: [], ...more });

function boot() {
  const follow = vi.fn(async () => {});
  const { window, document } = loadScripts(["static/js/connect-several.js"], {
    body: '<div class="agent-answer"><div id="first"></div></div><div class="agent-answer"><div id="second"></div></div>',
    before(win) {
      win.App = {
        t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]), projectChanges: { follow }, agentChat: { bringOver: vi.fn() }, connectHelpers: { read: (helpers) => helpers },
        connect: { chat: (id) => (id === CHAT ? { device: MAC, chat: "c".repeat(32) } : null), chatId: (device, id) => `pc_${device}_${id}` },
      };
    },
  });
  const [first, second] = ["first", "second"].map((id) => document.getElementById(id));
  return { window, document, first, second, follow, missing: window.App.connectSeveral.missing, shown: () => document.querySelectorAll(".several-missing").length };
}
const settled = () => new Promise((resolve) => { setTimeout(resolve, 5); });

describe("App.connectSeveral.missing", () => {
  it("looks into the copy of the answer that was taken, once for a chat that opens", async () => {
    const { window, first, second, follow, missing, shown } = boot();
    missing(first, chosen());
    missing(second, later(5));
    missing(second, later(5));
    await settled();
    expect(shown()).toBe(1);
    expect(first.nextElementSibling.className).toBe("several-missing");
    expect(first.nextElementSibling.hidden).toBe(true);
    expect(follow.mock.calls[0][1].summary).toBe(true);
    expect(follow).toHaveBeenCalledTimes(1);
    expect(follow.mock.calls[0][1].chat).toBe(`pc_${MAC}_${TAKEN}`);
    follow.mock.calls[0][1].bring();
    expect(window.App.agentChat.bringOver).toHaveBeenCalledWith("Bring the changes from Opus’s answer into the project.", "one");
  });

  it("says nothing while its part of the page does not come, and asks again when the line is back", async () => {
    const { window, first, follow, missing } = boot();
    const load = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    window.App.later = { load };
    missing(first, chosen());
    await settled();
    expect(follow).not.toHaveBeenCalled();
    window.dispatchEvent(new window.Event("online"));
    await settled();
    expect(follow).toHaveBeenCalledTimes(1);
    expect(load.mock.calls).toEqual([["project-files", { quiet: true }], ["project-files", { quiet: true }]]);
    window.dispatchEvent(new window.Event("online"));
    await settled();
    expect(follow).toHaveBeenCalledTimes(1);
  });

  it("looks again after a later answer of the same chat, and when the computer could not be asked", async () => {
    const { first, second, follow, missing } = boot();
    follow.mockRejectedValueOnce(new Error("away"));
    missing(first, chosen());
    await settled();
    missing(first, chosen());
    await settled();
    expect(follow).toHaveBeenCalledTimes(2);
    missing(second, later(5, { status: "pending" }));
    missing(second, later(5, { plan_chat: `pc_${MAC}_${"e".repeat(32)}` }));
    await settled();
    expect(follow).toHaveBeenCalledTimes(2);
    missing(second, later(5));
    await settled();
    expect(follow).toHaveBeenCalledTimes(3);
  });

  it("goes with a choice that was refused, and shows the next one of the same turn", async () => {
    const { first, follow, missing, shown } = boot();
    missing(first, chosen());
    missing(first, chosen({ agent_settings: { several: [] } }));
    expect(shown()).toBe(0);
    missing(first, chosen({ agent_settings: { several: [], picked: OTHER } }));
    await settled();
    expect(shown()).toBe(1);
    expect(follow.mock.calls.map(([, { chat }]) => chat)).toEqual([`pc_${MAC}_${OTHER}`]);
  });

  it("shows nothing where nobody took an answer, or none had a copy, and goes with its answer", async () => {
    const { first, follow, missing, shown } = boot();
    missing(first, chosen({ agent_settings: { several: [] } }));
    missing(first, chosen({ agent_activity: [{ name: "ask_several", helpers: [{ id: TAKEN }] }] }));
    missing(first, chosen({ plan_chat: "" }));
    await settled();
    expect([shown(), follow.mock.calls.length]).toEqual([0, 0]);
    missing(first, chosen());
    expect(shown()).toBe(1);
    missing(first, later(6));
    expect(shown()).toBe(0);
    missing(first, chosen());
    missing(first, null);
    expect(shown()).toBe(0);
  });

  it("keeps one hidden panel anchor for the newest answer in a separate chat", async () => {
    const { window, first, second, missing, shown } = boot();
    const copy = vi.fn(async (host) => { host._changes = { count: 2 }; });
    Object.assign(window.App, { connectCopy: { follow: copy } });
    window.App.connect.project = () => ({ copy: true });
    const answer = (second) => later(second, { agent_settings: {} });
    missing(second, answer(5));
    missing(first, answer(2));
    await settled();
    expect(shown()).toBe(1);
    expect(second.nextElementSibling.className).toBe("several-missing");
    expect(second.nextElementSibling.hidden).toBe(true);
    expect(copy.mock.calls.map(([, { answer: chat, own, turn }]) => [chat, own, turn])).toEqual([[CHAT, true, "later-5"]]);
    expect(window.App.connectSeveral.waiting(CHAT)).toMatchObject([{ own: true, answer: CHAT, files: 2 }]);
    copy.mock.calls[0][1].bring();
    expect(window.App.agentChat.bringOver).toHaveBeenCalledWith("Combine the changes with those made in the project.", "later-5");
    // Discarded, the next look at the chat takes the list away.
    window.App.connect.project = () => ({});
    missing(second, answer(5));
    expect(shown()).toBe(0);
  });

  it("lets the computer bring over what was taken where it can", async () => {
    const { window, first, follow, missing } = boot();
    const copy = vi.fn(async () => {});
    window.App.connectCopy = { follow: copy };
    window.App.connect.devices = () => [{ id: MAC, copies: true }];
    missing(first, chosen());
    await settled();
    expect([copy.mock.calls.length, follow.mock.calls.length]).toEqual([1, 0]);
  });
});

it("version evidence: a live column, tab and choice update together when its helper names the model", () => {
  const { window, first } = boot();
  const app = window.App;
  Object.assign(app.connectHelpers, { mark: () => "", sign: vi.fn(), keepTime: vi.fn(), line: () => "" });
  app.agentActivity = { newestSentence: () => "" };
  const answer = first.parentNode;
  const view = { key: "test", several: [{ model_id: "plan:claude:opus", label: "Claude Opus 5.6" }], helpers: [] };
  app.connectSeveral.render(answer, view);
  expect(answer.querySelector(".several-label").textContent).toBe("Claude Opus");
  app.connectSeveral.render(answer, { ...view, helpers: [{ id: TAKEN, label: "Claude Opus 5.7", answered_model: "claude-opus-5-7", state: "running" }] });
  expect([...answer.querySelectorAll(".several-label")].map(node => node.textContent)).toEqual(["Claude Opus 5.7", "Claude Opus 5.7"]);
  expect(answer.querySelector(".several-take").getAttribute("aria-label")).toContain("Claude Opus 5.7");
  expect(answer.querySelector(".several-answer").getAttribute("aria-label")).toBe("Claude Opus 5.7");
  window.close();
});
