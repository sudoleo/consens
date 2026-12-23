/**
 * What the answer that was taken changed, under that answer until it is in the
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
        t: (text) => text, projectChanges: { follow }, agentChat: { bringOver: vi.fn() }, connectHelpers: { read: (helpers) => helpers },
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
    expect(follow).toHaveBeenCalledTimes(1);
    expect(follow.mock.calls[0][1].chat).toBe(`pc_${MAC}_${TAKEN}`);
    follow.mock.calls[0][1].bring();
    expect(window.App.agentChat.bringOver).toHaveBeenCalledWith("Opus", "one");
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
});
