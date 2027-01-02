/**
 * A chat on the user's computer as a Markdown file (static/js/connect-export.js):
 * the same document chat_export.py writes, whose test reads the same fixture
 * (tests/test_chat_export.py).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const read = name => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const { title, turns } = JSON.parse(read("chat_export.json"));
const format = JSON.parse(read("composer_quote_format.json"));
// The reader's own time is the file's: written so that this machine's zone reads as UTC.
const here = value => value && new Date(Date.parse(value) + new Date(value).getTimezoneOffset() * 60000).toISOString();
const local = turns.map(turn => ({ ...turn, created_at: here(turn.created_at), completed_at: here(turn.completed_at) }));

function boot(fetch) {
  const { window } = loadScripts(["static/js/reactions.js", "static/js/connect-several.js", "static/js/connect-export.js"], { before(win) {
    win.auth = { currentUser: { uid: "u", getIdToken: async () => "token" } };
    win.App = { t: text => text, quote: { format }, connect: { chat: () => null, subscribe() {}, fetch } };
  } });
  return window.App.connectExport;
}

describe("a chat on the user's computer as a file", () => {
  it("is the document the server writes", () => {
    expect(boot().write(title, local)).toBe(read("chat_export.md"));
  });

  it("exports the messages added by the user outside a quoted passage, without tool steps", () => {
    const text = boot().write("Trip", [{ question: "Plan it" + format.typedMarker + "Train" + format.close,
      agent_activity: [{ from_user: true, text: "Friday only" }, { kind: "tool", text: "Look up prices" },
        { from_user: true, text: "Under €600" }], consensus: "Done" }, { question: "What time?", consensus: "10 am" }]);
    expect(text).toContain("> Train\n\nFriday only\n\nUnder €600\n\n## Answer");
    expect(text.match(/Friday only|What time\?/g)).toEqual(["Friday only", "What time?"]);
    expect(text).not.toContain("Look up prices");
  });

  it("leaves out a reaction, whose words are for the model", () => {
    const text = boot().write("Trip", [{ question: "Plan it", agent_activity: [{ from_user: true, text: "👍 “Looking at trains”\n[Reaction to what you just said: it is right. Go on as planned, no reply is needed.]" },
      { from_user: true, text: "Friday only" }], consensus: "Done" }]);
    expect(text).toContain("Plan it\n\nFriday only\n\n## Answer");
  });

  it("reads every page of the chat, and rejects when the computer is away", async () => {
    const fetch = vi.fn(async url => ({ ok: true, status: 200, json: async () => (url.includes("cursor=n1") ? { turns: [local[1]] }
      : { turns: [local[0]], has_more: true, next_cursor: "n1" }) }));
    const file = await boot(fetch).file("pc_mac_a", title);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/bookmarks/pc_mac_a/conversation?limit=100", "/bookmarks/pc_mac_a/conversation?limit=100&cursor=n1"]);
    expect(file.type).toContain("text/markdown");
    await expect(boot(async () => ({ ok: false, status: 503 })).file("pc_mac_a", title)).rejects.toMatchObject({ status: 503 });
  });

  it("gives each answer its name while none of several is chosen", () => {
    const text = boot().write("", [{ question: "Which?", status: "completed", sources: [], consensus: "A says.\n\nB says.",
      agent_settings: { several: [{ label: "Opus 5.6", at: [0, 7] }, { label: "GPT", at: [9, 16] }] } }]);
    expect(text).toContain("## Opus 5.6\n\nA says.");
    expect(text).toContain("## GPT\n\nB says.");
  });
});

it("answer evidence: Markdown names the model that answered after a redirect", () => {
  const agent_settings = { model_id: "plan:claude:opus", label: "Claude Opus 5.7", answered_model: "claude-opus-5-7", rerouted: { to: "Claude Opus 5.7" } };
  const doc = boot().write("Trip", [{ question: "Go?", consensus: "Yes.", agent_settings }]);
  expect(doc).toContain("Claude Opus 5.7");
  expect(doc).not.toContain("Claude Opus 5.6");
});

it("old answers and columns keep only their Claude family", () => {
  const one = { model_id: "plan:claude:opus", label: "Claude Opus 5.6" };
  for (const agent_settings of [one, { ...one, rerouted: { to: "Claude Opus 5.4" } }, { several: [{ ...one, at: [0, 3] }, { label: "GPT", at: [4, 6] }] }]) {
    const doc = boot().write("Trip", [{ question: "Go?", consensus: "Yes OK", agent_settings }]);
    expect(doc).toContain("Claude Opus");
    expect(doc).not.toMatch(/5\.[46]/);
  }
});

it("legacy Claude names without an id lose only the unproven version", () => {
  const agent_settings = { model_id: "", label: "Claude Opus 5.6", rerouted: { to: "Claude Opus 5.4" } };
  const doc = boot().write("Trip", [{ question: "Go?", consensus: "Keep Claude Opus 5.6 in the answer.", agent_settings }]);
  expect(doc).toContain("Keep Claude Opus 5.6 in the answer.");
  expect(doc.split("Keep")[0]).toContain("Claude Opus");
  expect(doc.split("Keep")[0]).not.toMatch(/5\.6|5\.4/);
});

it("confirmed id beats a conflicting Claude label in exports", () => {
  for (const model_id of ["", "plan:claude:opus"]) {
    const agent_settings = { model_id, label: "Claude Opus 5.6", answered_model: "claude-opus-5-7" };
    const doc = boot().write("Trip", [{ question: "Go?", consensus: "Yes.", agent_settings }]);
    expect(doc).toContain("Claude Opus 5.7");
    expect(doc).not.toContain("5.6");
  }
});
