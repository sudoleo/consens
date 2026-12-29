/**
 * What stands on every chat of the sidebar beside its name
 * (static/js/chat-about.js): the project at the left, the plan at the right,
 * between them only what is not at rest, and the ring of a chat at work.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const CLAUDE = "pc_mac_1", OWN = "c1";

function boot({ inbox = false } = {}) {
  const state = { author: "claude", tasks: {}, standing: {}, runs: {} };
  const { window, document } = loadScripts(["static/js/run-clock.js", "static/js/chat-about.js"], {
    body: `<div id="bookmarksContainer">${[CLAUDE, OWN].map((id) => `<div class="bookmark" data-id="${id}"><p>${id}</p><span class="run-entry-status"></span></div>`).join("")}</div>`,
    before(win) {
      win.MODEL_FAMILIES = [["anthropic", "claude"], ["openai", "chatgpt"], ["gemini", "gemini-icon"]].map(([provider, file]) => ({ provider, icon: `/static/icons/chat_icons/${file}.png`, iconClass: file === "chatgpt" ? "chatgpt-logo" : "" }));
      win.App = {
        t: (text) => text,
        connect: { PROVIDERS: { claude: { name: "Claude", family: "anthropic" }, gemini: { name: "Gemini", family: "gemini" } }, author: (id) => (id === CLAUDE ? state.author : "") },
        connectTasks: { get: (id) => state.tasks[id], line: (task) => task.words || "" },
        connectFolders: { decorate: vi.fn() },
        chatProjects: { folderGlyph: () => "<svg></svg>" },
        inbox: { on: () => inbox, standing: (id) => state.standing[id] || null },
        runRegistry: { get: (id) => state.runs[id] },
      };
    },
  });
  window.App.format = { duration: (ms) => `${Math.round(ms / 60000)}m`, time: () => "14:00", weekday: () => "Mon" };
  const row = (id) => document.querySelector(`.bookmark[data-id="${id}"]`);
  const dress = (id, place) => { window.App.chatAbout.dress(row(id), place); return row(id); };
  const says = (id) => [...row(id).querySelectorAll(".chat-about > *")].filter((node) => !node.hidden && (node.textContent || node.matches(".chat-plan, .folder-art")))
    .map((node) => node.textContent || node.getAttribute("aria-label") || node.getAttribute("alt") || "icon");
  return { window, document, state, dress, says, row };
}

afterEach(() => { vi.useRealTimers(); });

describe("App.chatAbout", () => {
  it("has the project at the left and the plan at the right, wherever the chat stands", () => {
    const { dress, says, window, row } = boot();
    dress(CLAUDE, { name: "website", hint: "Mac", folder: { device: "mac", id: "f" } });
    dress(OWN, null);
    expect(says(CLAUDE)).toEqual(["icon", "website · Mac", "Claude"]);
    expect(says(OWN)).toEqual(["consens.io"]);
    expect(row(OWN).classList.contains("is-short")).toBe(true);
    expect(row(CLAUDE).classList.contains("is-short")).toBe(false);
    expect(window.App.connectFolders.decorate).toHaveBeenCalledWith(expect.anything(), "mac", "f");
    // Out of the project again, without a word about where it stood.
    dress(CLAUDE, null);
    expect(says(CLAUDE)).toEqual(["Claude"]);
    expect(row(CLAUDE).classList.contains("is-short")).toBe(true);
    dress(CLAUDE, { name: "Trip" });
    expect(row(CLAUDE).classList.contains("is-short")).toBe(false);
  });

  it("has the sign of the plan's maker, whatever its file is called", () => {
    const { dress, state } = boot();
    const sign = () => dress(CLAUDE, null).querySelector("img.chat-plan").getAttribute("src");
    expect(sign()).toBe("/static/icons/chat_icons/claude.png");
    state.author = "gemini";
    expect(sign()).toBe("/static/icons/chat_icons/gemini-icon.png");
  });

  it("touches nothing on a row that already says it", () => {
    const { dress, window } = boot();
    const place = { name: "website", hint: "Mac", folder: { device: "mac", id: "f" } };
    dress(CLAUDE, place);
    dress(OWN, null);
    const seen = new window.MutationObserver(() => {});
    seen.observe(window.document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    dress(CLAUDE, place);
    dress(OWN, null);
    expect(seen.takeRecords().map((record) => record.attributeName || record.type)).toEqual([]);
  });

  it("keeps the project it was given, and writes nothing that did not change", async () => {
    const { dress, says, row, window } = boot();
    dress(OWN, { name: "Trip", hint: "", folder: null });
    const seen = vi.fn();
    new window.MutationObserver(seen).observe(row(OWN), { subtree: true, childList: true, attributes: true, characterData: true });
    dress(OWN);
    await new Promise((resolve) => setTimeout(resolve));
    expect(says(OWN)).toEqual(["icon", "Trip", "consens.io"]);
    expect(seen).not.toHaveBeenCalled();
  });

  it("turns a ring and counts while the chat works, has a check once it is done, and is quiet once it is read", () => {
    const { state, dress, row } = boot();
    const sign = () => row(CLAUDE).querySelector(":scope > .chat-sign");
    state.tasks[CLAUDE] = { state: "running", since: Date.now() - 3 * 60000 };
    dress(CLAUDE, null);
    expect([row(CLAUDE).dataset.task, sign().classList.contains("spinner"), sign().getAttribute("aria-label")]).toEqual(["running", true, "Working"]);
    expect(row(CLAUDE).querySelector(".chat-state").textContent).toBe("3m");
    state.tasks[CLAUDE] = { state: "done", words: "It is cheaper." };
    dress(CLAUDE);
    expect(sign().querySelectorAll("svg")).toHaveLength(1);
    expect([sign().classList.contains("spinner"), sign().hidden, sign().getAttribute("aria-label")]).toEqual([false, false, "Done, not opened yet"]);
    expect(row(CLAUDE).querySelector(".chat-state").textContent).toBe("");
    expect(row(CLAUDE).querySelector(".chat-about").title).toBe("It is cheaper.");
    delete state.tasks[CLAUDE];
    dress(CLAUDE);
    expect([row(CLAUDE).dataset.task, sign().hidden, row(CLAUDE).querySelector(".chat-about").title]).toEqual([undefined, true, ""]);
    expect(sign().childElementCount).toBe(0);
  });

  it("says in a word what needs the person or waits", () => {
    const { state, dress, row } = boot({ inbox: true });
    const word = (standing) => { state.standing[OWN] = standing; dress(OWN, null); return [row(OWN).querySelector(".chat-state").textContent, row(OWN).querySelector(".chat-sign").hidden]; };
    expect(word({ state: "asking", asks: "Which one?" })).toEqual(["Needs you", false]);
    expect(row(OWN).querySelector(".chat-about").title).toBe("Which one?");
    expect(word({ state: "failed" })).toEqual(["Failed", false]);
    // A used-up allowance or plan is no error, and has a sign of its own.
    expect(word({ state: "failed", spent: true })).toEqual(["Limit reached", false]);
    const sign = row(OWN).querySelector(".chat-sign");
    expect([sign.dataset.state, sign.querySelectorAll("svg").length, sign.hasAttribute("aria-label")]).toEqual(["spent", 1, false]);
    expect(word({ state: "failed", task: { code: "limit_reached", words: "Your Claude plan is used up." } })).toEqual(["Limit reached", false]);
    expect(row(OWN).querySelector(".chat-about").title).toBe("Your Claude plan is used up.");
    expect(word({ state: "failed" })).toEqual(["Failed", false]);
    expect(word({ state: "queued" })).toEqual(["Waiting", true]);
    expect(word({ state: "later", later: Date.now() })).toEqual(["14:00", true]);
    expect(word({ state: "later", later: Date.now() + 3 * 864e5 })).toEqual(["Mon", true]);
  });

  it("knows a run of this page before anybody else does", () => {
    const { state, dress, row } = boot();
    Object.assign(row(OWN).dataset, { runId: "r" });
    row(OWN).classList.add("is-pending");
    state.runs.r = { startedAt: Date.now() - 2 * 60000 };
    dress(OWN, null);
    expect([row(OWN).dataset.task, row(OWN).querySelector(".chat-state").textContent]).toEqual(["running", "2m"]);
    row(OWN).classList.add("is-paused");
    dress(OWN);
    expect(row(OWN).dataset.task).toBe("asking");
    row(OWN).classList.remove("is-pending", "is-paused");
    row(OWN).querySelector(".run-entry-status").textContent = "Stopped";
    dress(OWN);
    expect([row(OWN).dataset.task, row(OWN).querySelector(".chat-state").textContent]).toEqual([undefined, "Stopped"]);
  });

  it("says how far an order is instead of how long it takes, unless its tasks stand beside it", () => {
    const { state, dress, row, window } = boot();
    state.tasks[CLAUDE] = { state: "running", since: Date.now() - 2 * 60000 };
    window.App.connectTasks.whole = (id, own) => (id === CLAUDE ? { state: "running", since: own.since, progress: "2 of 4 done" } : own);
    const words = () => row(CLAUDE).querySelector(".chat-state").textContent;
    dress(CLAUDE, null);
    expect(words()).toBe("2 of 4 done");
    window.App.chatAbout.dress(row(CLAUDE), null, { apart: true });
    expect(words()).toBe("2m");
    // As the list left it, when only the time went on.
    dress(CLAUDE);
    expect(words()).toBe("2m");
    window.App.chatAbout.dress(row(CLAUDE), null, { apart: false });
    expect(words()).toBe("2 of 4 done");
  });
});
