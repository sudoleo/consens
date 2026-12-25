/**
 * Saved memories: the Settings panel (user-memory.js) as Agent's switch and
 * the hint under an answer use it, and the "Memory updated" note under an
 * Agent answer (agent-memory.js). The panel is the shipped template
 * (helpers/memoryPanel.mjs); the grouped list itself is user-memory.test.mjs.
 */
import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";
import { ENGLISH_QUESTION, GERMAN_SCRIPTS, settleGerman, useGerman } from "./helpers/german.mjs";
import { MARKUP, MEMORY_SCRIPTS, answerConfirm } from "./helpers/memoryPanel.mjs";

async function settle() {
  // A request reads its body through App.readJson (app-text.js): a few more
  // microtasks per request than response.json() alone.
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
}

function bootSettings(scripts = [], extraBody = "", { german = false } = {}) {
  const server = {
    profile: { schema_version: 2, enabled: true, auto_memory: false, role: "Nurse", focus: "", style: "", constraints: "", notes: "" },
    revision: 3,
    items: [{ id: "m1a2b3c", text: "Prefers tea.", group: "style", origin: "agent", created_at: "2026-10-01T10:00:00+00:00", updated_at: "2026-10-01T10:00:00+00:00" }],
    itemsRevision: 7,
    calls: [],
  };
  const all = [...MEMORY_SCRIPTS, ...scripts];
  const { window, document, dom } = loadScripts(german ? [...GERMAN_SCRIPTS, ...all] : all, {
    body: MARKUP + extraBody,
    before(win) {
      if (german) useGerman(win);
      win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
      win.HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
      win.HTMLDialogElement.prototype.close ||= function () { this.open = false; this.dispatchEvent(new win.Event("close")); };
      win.fetch = async (url, options = {}) => {
        const ok = data => ({ ok: true, status: 200, json: async () => data });
        // Connected apps and the change log are their own suites.
        if (!/^\/api\/my\/memory(\/items)?$/.test(url)) return ok({ connections: [], limit: 10, changes: [] });
        const body = options.body ? JSON.parse(options.body) : null;
        server.calls.push({ url, method: options.method || "GET", body });
        const listing = () => ({ items: server.items, items_revision: server.itemsRevision, limits: { items: 100, item_chars: 300 } });
        if (url === "/api/my/memory/items" && options.method === "POST") {
          if (server.staleListing) {
            server.items = [...server.items, { id: "m9f8e7d", text: body.changes[0].text, group: body.changes[0].group, origin: "user" }];
            server.itemsRevision += 1;
            return ok({ status: "success", result: "applied", items_stale: true });
          }
          if (body.expected_revision !== server.itemsRevision) {
            return { ok: false, status: 409, json: async () => ({ error: { error_code: "revision_conflict", message: "Changed.", revision: server.itemsRevision } }) };
          }
          for (const change of body.changes) {
            if (change.op === "add") server.items = [...server.items, { id: "m9f8e7d", text: change.text, group: change.group, origin: "user" }];
            if (change.op === "delete") server.items = server.items.filter(item => item.id !== change.id);
            if (change.op === "update") server.items = server.items.map(item => item.id === change.id ? { ...item, text: change.text, origin: "user" } : item);
          }
          server.itemsRevision += 1;
          return ok({ status: "success", result: "applied", change_id: "c1", ...listing() });
        }
        if (url === "/api/my/memory/items" && options.method === "DELETE") {
          server.items = [];
          server.itemsRevision += 1;
          return ok({ status: "success", ...listing() });
        }
        if (options.method === "PUT") {
          const { expected_revision: _ignored, ...fields } = body;
          server.profile = { schema_version: 2, ...fields };
          server.revision += 1;
          return ok({ memory: server.profile, revision: server.revision });
        }
        return ok({ memory: server.profile, revision: server.revision, ...listing() });
      };
    },
  });
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  return { window, document, dom, server };
}

async function open(ctx) {
  ctx.document.getElementById("editSystemPromptBtn").click();
  await settle();
}

// "Nurse" in the old Role field could not move into a memory: it is a row
// of Who you are, and an open edit of it is the panel's only draft.
function editRole(ctx, text) {
  const row = () => ctx.document.querySelector("#memoryItemsList [data-key='field:role']");
  row().querySelector(".memory-row-text").click();
  const field = row().querySelector("textarea");
  field.value = text;
  field.dispatchEvent(new ctx.window.Event("input", { bubbles: true }));
  return () => row().querySelector("textarea");
}

const puts = ctx => ctx.server.calls.filter(call => call.method === "PUT");

describe("Settings: Let Agent update memory", () => {
  it("saves only the switch and keeps an open edit", async () => {
    const ctx = bootSettings();
    await open(ctx);
    const auto = ctx.document.getElementById("memoryAutoSwitch");
    expect(auto.checked).toBe(false);
    const field = editRole(ctx, "Half-typed draft");
    auto.checked = true;
    auto.dispatchEvent(new ctx.window.Event("change"));
    await settle();
    const put = puts(ctx)[0];
    expect(put.body.auto_memory).toBe(true);
    expect(put.body.role).toBe("Nurse");
    expect(put.body.expected_revision).toBe(3);
    expect(field().value).toBe("Half-typed draft");
    // Saving the edit later keeps the switch on.
    expect(await ctx.window.App.userMemory.save()).toBe(true);
    expect(puts(ctx).at(-1).body).toMatchObject({ role: "Half-typed draft", auto_memory: true, expected_revision: 4 });
    ctx.dom.window.close();
  });

  it("is unavailable while memory itself is paused", async () => {
    const ctx = bootSettings();
    ctx.server.profile = { ...ctx.server.profile, enabled: false };
    await open(ctx);
    expect(ctx.document.getElementById("memoryAutoSwitch").disabled).toBe(true);
    ctx.dom.window.close();
  });

  it("can still be switched off after memory was paused first", async () => {
    const ctx = bootSettings();
    ctx.server.profile = { ...ctx.server.profile, auto_memory: true };
    await open(ctx);
    const enabled = ctx.document.getElementById("memoryEnabledSwitch");
    const auto = ctx.document.getElementById("memoryAutoSwitch");
    enabled.checked = false;
    enabled.dispatchEvent(new ctx.window.Event("change"));
    await settle();
    expect(auto.checked).toBe(true);
    expect(auto.disabled).toBe(false);
    auto.checked = false;
    auto.dispatchEvent(new ctx.window.Event("change"));
    await settle();
    expect(puts(ctx).at(-1).body).toMatchObject({ enabled: false, auto_memory: false });
    expect(auto.checked).toBe(false);
    // Off and paused: switching it back on waits for memory itself.
    expect(auto.disabled).toBe(true);
    ctx.dom.window.close();
  });
});

describe("Hint under an Agent answer", () => {
  const ANSWER = '<div><div id="agentAnswerBody"></div></div>';
  // The turn's content-free marker: memory readable, in use, opt-in off.
  const off = { used: false, auto: false, hint: true };
  function boot() {
    const ctx = bootSettings(["static/js/agent-memory.js", "static/js/memory-hint.js"], ANSWER);
    ctx.window.App.trackAppEvent = vi.fn();
    ctx.window.App.later = { load: vi.fn(async () => true) };
    ctx.nudge = async (...given) => { ctx.window.App.agentMemory.nudge(ctx.body, ...given); await settle(); };
    ctx.body = ctx.document.getElementById("agentAnswerBody");
    ctx.hint = () => ctx.document.querySelector(".agent-memory-hint");
    return ctx;
  }

  it("starts at the second finished answer, never while running or with memory updates on", async () => {
    const ctx = boot();
    const { nudge } = ctx;
    await nudge({ key: "run-1", finished: true, memory: off });
    expect(ctx.hint()).toBeNull();
    await nudge({ key: "run-2", finished: false, memory: off });
    expect(ctx.hint()).toBeNull();
    await nudge({ key: "run-3", finished: true, memory: { used: true, auto: true, hint: false } });
    expect(ctx.hint()).toBeNull();
    await nudge({ key: "run-4", finished: true, memory: off });
    expect(ctx.hint().textContent).toContain("Agent can remember details you share");
    // A re-render of the same answer keeps it; another answer clears it.
    await nudge({ key: "run-4", finished: true, memory: off });
    expect(ctx.document.querySelectorAll(".agent-memory-hint")).toHaveLength(1);
    await nudge({ key: "saved:turn" });
    expect(ctx.hint()).toBeNull();
    ctx.dom.window.close();
  });

  it("asks once per page, not again under the next answer of the same chat", async () => {
    const ctx = boot();
    const later = ctx.body.parentElement.cloneNode(true);
    ctx.body.parentElement.after(later);
    ctx.window.localStorage.setItem("consensio.memoryHint.v1", JSON.stringify({ answers: 3, shown: 0, off: false }));
    await ctx.nudge({ key: "run-1", finished: true, memory: off });
    ctx.window.App.agentMemory.nudge(later.firstElementChild, { key: "run-2", finished: true, memory: off });
    await settle();
    expect(ctx.document.querySelectorAll(".agent-memory-hint")).toHaveLength(1);
    expect(JSON.parse(ctx.window.localStorage.getItem("consensio.memoryHint.v1")).shown).toBe(1);
    ctx.dom.window.close();
  });

  it("shows at most three times and never again after Not now", async () => {
    const ctx = boot();
    const { nudge } = ctx;
    for (let i = 1; i <= 6; i += 1) await nudge({ key: `run-${i}`, finished: true, memory: off });
    const state = JSON.parse(ctx.window.localStorage.getItem("consensio.memoryHint.v1"));
    expect(state.shown).toBe(3);
    ctx.window.localStorage.setItem("consensio.memoryHint.v1", JSON.stringify({ answers: 5, shown: 0, off: false }));
    await nudge({ key: "run-7", finished: true, memory: off });
    [...ctx.hint().querySelectorAll("button")].find(b => b.textContent === "Not now").click();
    expect(ctx.hint()).toBeNull();
    await nudge({ key: "run-8", finished: true, memory: off });
    expect(ctx.hint()).toBeNull();
    ctx.dom.window.close();
  });

  it("never shows for paused memory, a failed memory read or older turns without the marker", async () => {
    const ctx = boot();
    const { nudge } = ctx;
    ctx.window.localStorage.setItem("consensio.memoryHint.v1", JSON.stringify({ answers: 3, shown: 0, off: false }));
    // Paused and unreadable memory both have auto === false; neither may get the hint.
    await nudge({ key: "paused", finished: true, memory: { used: false, auto: false, hint: false } });
    expect(ctx.hint()).toBeNull();
    await nudge({ key: "older-turn", finished: true, memory: { used: false, auto: false } });
    expect(ctx.hint()).toBeNull();
    expect(JSON.parse(ctx.window.localStorage.getItem("consensio.memoryHint.v1")).shown).toBe(0);
    ctx.dom.window.close();
  });

  it("asks for its file only once an answer has a reason for it, and is right about the answer that is there then", async () => {
    const ctx = boot();
    const { App } = ctx.window;
    ctx.window.localStorage.setItem("consensio.memoryHint.v1", JSON.stringify({ answers: 3, shown: 0, off: false }));
    let arrive;
    App.later.load = vi.fn(() => arriving);
    const arriving = new Promise(resolve => { arrive = resolve; });
    await ctx.nudge({ key: "run-1", finished: true, memory: { hint: false } });
    expect(App.later.load).not.toHaveBeenCalled();
    await ctx.nudge({ key: "run-2", finished: true, memory: off });
    expect(App.later.load).toHaveBeenCalledWith("memory-notes", { quiet: true });
    await ctx.nudge({ key: "another chat" });
    arrive(true);
    await settle();
    expect(ctx.hint()).toBeNull();
    ctx.dom.window.close();
  });

  it("Turn on reads fresh and switches on only Agent updates, keeping the profile", async () => {
    const ctx = boot();
    // Settings were loaded earlier in this page; another tab saved since.
    await open(ctx);
    ctx.server.revision = 5;
    ctx.window.localStorage.setItem("consensio.memoryHint.v1", JSON.stringify({ answers: 3, shown: 0, off: false }));
    await ctx.nudge({ key: "run-9", finished: true, memory: off });
    const before = ctx.server.calls.length;
    [...ctx.hint().querySelectorAll("button")].find(b => b.textContent === "Turn on").click();
    await vi.waitFor(() => expect(ctx.hint().textContent).toMatch(/Memory is on|Could not/));
    const calls = ctx.server.calls.slice(before);
    expect(calls.map(call => call.method)).toEqual(["GET", "PUT"]);
    expect(calls[1].body).toMatchObject({ enabled: true, auto_memory: true, role: "Nurse", expected_revision: 5 });
    expect(ctx.hint().textContent).toContain("Memory is on");
    expect(ctx.hint().textContent).toContain("Settings › Memory");
    expect(ctx.hint().textContent).not.toContain("under its answer");
    expect([...ctx.hint().querySelectorAll("button")].map(b => b.textContent)).toEqual(["Manage memory"]);
    expect(JSON.parse(ctx.window.localStorage.getItem("consensio.memoryHint.v1")).off).toBe(true);
    expect(ctx.window.App.trackAppEvent).toHaveBeenCalledWith("app_auto_memory_on", { source: "hint" });
    ctx.dom.window.close();
  });

  // With an open edit in Settings, Turn on failed ("Could not turn it on"),
  // though the edit is meant to stay and only the switch to be set. It
  // writes the switch with the saved texts, and the edit's Save still meets
  // what changed elsewhere meanwhile.
  it("Turn on beside an open edit sets only the switch and keeps the edit", async () => {
    const ctx = boot();
    await open(ctx);
    const field = editRole(ctx, "Half-typed draft");
    ctx.server.revision = 5;
    ctx.window.localStorage.setItem("consensio.memoryHint.v1", JSON.stringify({ answers: 3, shown: 0, off: false }));
    await ctx.nudge({ key: "run-11", finished: true, memory: off });
    const before = ctx.server.calls.length;
    [...ctx.hint().querySelectorAll("button")].find(b => b.textContent === "Turn on").click();
    await vi.waitFor(() => expect(ctx.hint().textContent).toMatch(/Memory is on|Could not/));
    expect(ctx.hint().textContent).toContain("Memory is on");
    const calls = ctx.server.calls.slice(before);
    expect(calls.map(call => call.method)).toEqual(["GET", "PUT"]);
    expect(calls[1].body).toMatchObject({ enabled: true, auto_memory: true, role: "Nurse", expected_revision: 5 });
    expect(field().value).toBe("Half-typed draft");
    expect(ctx.document.getElementById("memoryAutoSwitch").checked).toBe(true);
    // The edit was started on revision 3: its Save meets the newer memory.
    await ctx.window.App.userMemory.save();
    expect(puts(ctx).at(-1).body).toMatchObject({ role: "Half-typed draft", auto_memory: true, expected_revision: 3 });
    ctx.dom.window.close();
  });

  it("Turn on never un-pauses memory that was paused in the meantime", async () => {
    const ctx = boot();
    ctx.server.profile = { ...ctx.server.profile, enabled: false };
    ctx.window.localStorage.setItem("consensio.memoryHint.v1", JSON.stringify({ answers: 3, shown: 0, off: false }));
    await ctx.nudge({ key: "run-10", finished: true, memory: off });
    [...ctx.hint().querySelectorAll("button")].find(b => b.textContent === "Turn on").click();
    await vi.waitFor(() => expect(ctx.hint().textContent).toContain("Could not turn it on"));
    expect(ctx.server.calls.some(call => call.method === "PUT")).toBe(false);
    ctx.dom.window.close();
  });
});

describe("Settings: fresh state", () => {
  it("reads memory again on every open, so switches from another tab never go stale", async () => {
    const ctx = bootSettings();
    await open(ctx);
    expect(ctx.document.getElementById("memoryAutoSwitch").checked).toBe(false);
    ctx.server.profile = { ...ctx.server.profile, auto_memory: true };
    ctx.server.revision = 4;
    await open(ctx);
    expect(ctx.server.calls.filter(call => call.method === "GET")).toHaveLength(2);
    expect(ctx.document.getElementById("memoryAutoSwitch").checked).toBe(true);
    ctx.dom.window.close();
  });

  it("keeps an open edit when the settings open again", async () => {
    const ctx = bootSettings();
    await open(ctx);
    const field = editRole(ctx, "Half-typed draft");
    ctx.server.profile = { ...ctx.server.profile, role: "Changed elsewhere" };
    await open(ctx);
    expect(field().value).toBe("Half-typed draft");
    ctx.dom.window.close();
  });

  it("reports a save as done and reloads the list when only the server's re-read failed", async () => {
    const ctx = bootSettings();
    await open(ctx);
    ctx.server.staleListing = true;
    ctx.document.querySelector(".memory-group[data-group='role'] .memory-add").click();
    ctx.document.getElementById("memoryItemInput").value = "Lives in Munich.";
    ctx.document.getElementById("memoryItemAddForm").dispatchEvent(new ctx.window.Event("submit", { cancelable: true }));
    await settle();
    await vi.waitFor(() => expect(ctx.document.getElementById("memoryItemsList").textContent).toContain("Lives in Munich."));
    expect(ctx.server.calls.at(-1).method).toBe("GET");
    // Done: the field is empty for the next one, and nothing says it failed.
    expect(ctx.document.getElementById("memoryItemInput").value).toBe("");
    expect(ctx.document.getElementById("memoryItemAddForm").querySelector(".memory-edit-note")?.dataset.tone || "").not.toBe("error");
    ctx.dom.window.close();
  });
});

describe("Settings: saved memories", () => {
  // A memory is the reader's own sentence: a German page labels it, and
  // leaves the words alone (docs/i18n.md).
  it("shows a memory as written on a German page", async () => {
    const ctx = bootSettings(undefined, "", { german: true });
    ctx.server.items = [{ id: "m1a2b3c", text: ENGLISH_QUESTION, group: "focus", origin: "user" }];
    await open(ctx);
    await settleGerman(ctx.window);
    const row = ctx.document.querySelector(".memory-row[data-item-id='m1a2b3c']");
    expect(row.querySelector(".memory-text").textContent).toBe(ENGLISH_QUESTION);
    expect(row.querySelector(".memory-row-meta").textContent).toBe("Von dir hinzugefügt");
    expect(ctx.document.querySelector(".memory-group[data-group='focus'] h4").textContent).toBe("Woran du arbeitest");
    ctx.dom.window.close();
  });

  it("lists, adds, edits and deletes memories against the list revision", async () => {
    const ctx = bootSettings();
    await open(ctx);
    const list = ctx.document.getElementById("memoryItemsList");
    expect(list.textContent).toContain("Prefers tea.");
    expect(list.textContent).toContain("Saved by Agent");
    expect(ctx.document.getElementById("memoryItemsEmpty").hidden).toBe(true);

    ctx.document.querySelector(".memory-group[data-group='style'] .memory-add").click();
    ctx.document.getElementById("memoryItemInput").value = "Lives in Munich.";
    ctx.document.getElementById("memoryItemAddForm").dispatchEvent(new ctx.window.Event("submit", { cancelable: true }));
    await settle();
    const add = ctx.server.calls.find(call => call.method === "POST");
    expect(add.body).toEqual({ changes: [{ op: "add", text: "Lives in Munich.", group: "style" }], expected_revision: 7 });
    expect(list.textContent).toContain("Lives in Munich.");
    expect(ctx.document.getElementById("memoryItemInput").value).toBe("");

    const row = () => list.querySelector('.memory-row[data-item-id="m1a2b3c"]');
    row().querySelector(".memory-row-text").click();
    const input = row().querySelector("textarea");
    input.value = "Prefers green tea.";
    input.dispatchEvent(new ctx.window.Event("input", { bubbles: true }));
    row().querySelector("[data-edit='save']").click();
    await settle();
    expect(ctx.server.calls.at(-1).body.changes).toEqual([{ op: "update", id: "m1a2b3c", text: "Prefers green tea." }]);
    expect(list.textContent).toContain("Prefers green tea.");

    row().querySelector(".memory-row-more").click();
    ctx.document.querySelector(".memory-menu [data-action='delete']").click();
    await settle();
    expect(ctx.server.calls.at(-1).body.changes).toEqual([{ op: "delete", id: "m1a2b3c" }]);
    expect([...list.querySelectorAll(".memory-row:not(.is-leaving)")].map(node => node.textContent).join(" "))
      .not.toContain("green tea");
    ctx.dom.window.close();
  });

  it("reloads the list instead of overwriting when Agent wrote in between", async () => {
    const ctx = bootSettings();
    await open(ctx);
    ctx.server.itemsRevision = 9;
    ctx.server.items = [...ctx.server.items, { id: "m0000aa", text: "Saved by a run in another tab.", group: "role", origin: "agent" }];
    ctx.document.querySelector(".memory-group[data-group='role'] .memory-add").click();
    ctx.document.getElementById("memoryItemInput").value = "New";
    ctx.document.getElementById("memoryItemAddForm").dispatchEvent(new ctx.window.Event("submit", { cancelable: true }));
    await settle();
    expect(ctx.document.getElementById("memoryItemAddForm").querySelector(".memory-edit-note").dataset.tone).toBe("error");
    expect(ctx.document.getElementById("memoryItemInput").value).toBe("New");
    expect(ctx.document.getElementById("memoryItemsList").textContent).toContain("Saved by a run in another tab.");
    ctx.dom.window.close();
  });

  it("asks once, in the app's dialog, before deleting every memory", async () => {
    const ctx = bootSettings();
    await open(ctx);
    ctx.document.getElementById("clearMemoryItemsBtn").click();
    const dialog = await answerConfirm(ctx, false);
    expect(dialog.querySelector("h2").textContent).toBe("Delete all memories?");
    expect(ctx.server.calls.some(call => call.method === "DELETE")).toBe(false);
    ctx.document.getElementById("clearMemoryItemsBtn").click();
    await answerConfirm(ctx, true);
    expect(ctx.server.calls.some(call => call.method === "DELETE")).toBe(true);
    expect(ctx.document.querySelectorAll("#memoryItemsList .memory-row[data-item-id]:not(.is-leaving)")).toHaveLength(0);
    // What is left of the old profile is not a memory: it stays.
    expect(ctx.document.querySelector("#memoryItemsList [data-key='field:role']")).toBeTruthy();
    ctx.dom.window.close();
  });
});

describe("Memory updated under an answer", () => {
  const CHANGE = "0123456789abcdef";

  function bootNote() {
    const calls = [];
    const ctx = loadScripts(["static/js/agent-memory.js"], {
      body: '<div><div id="answer"></div></div><button id="editSystemPromptBtn"></button>',
      before(win) {
        win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
        win.fetch = vi.fn(async (url, options) => {
          calls.push({ url, method: options.method });
          return { ok: true, status: 200, json: async () => ({ status: "success" }) };
        });
      },
    });
    return { ...ctx, calls };
  }

  it("shows each change and undoes them with one request per change", async () => {
    const { window: w, document: d, dom, calls } = bootNote();
    const body = d.getElementById("answer");
    const changed = vi.fn();
    w.addEventListener("consensio:memory-changed", changed);
    w.App.agentMemory.render(body, { key: "turn", running: true, changes: [
      { change_id: CHANGE, op: "update", item_id: "m1a2b3c", text: "Lives in Munich.", undone: false },
      { change_id: CHANGE, op: "add", item_id: "m4d5e6f", text: "Has a dog.", undone: false },
      { change_id: CHANGE, op: "noop", item_id: "m7a8b9c", text: "Ignored." },
    ] });
    const note = body.nextElementSibling;
    expect(note.classList.contains("agent-memory-note")).toBe(true);
    expect(note.textContent).toContain("Memory updated");
    expect(note.textContent).toContain("Updated: Lives in Munich.");
    expect(note.textContent).toContain("Saved: Has a dog.");
    expect(note.textContent).not.toContain("Ignored.");
    [...note.querySelectorAll("button")].find(button => button.textContent === "Undo").click();
    await vi.waitFor(() => expect(note.textContent).toContain("Memory change undone"));
    expect(calls).toEqual([{ url: `/api/my/memory/changes/${CHANGE}/undo`, method: "POST" }]);
    expect(changed).toHaveBeenCalled();
    // A re-render from the (older) saved turn does not offer Undo again.
    w.App.agentMemory.render(body, { key: "turn", running: true, changes: [
      { change_id: CHANGE, op: "add", item_id: "m4d5e6f", text: "Has a dog.", undone: false }] });
    expect([...note.querySelectorAll("button")].find(button => button.textContent === "Undo").hidden).toBe(true);
    // The final answer carries no note.
    w.App.agentMemory.render(body, { key: "turn", changes: [
      { change_id: CHANGE, op: "add", item_id: "m4d5e6f", text: "Has a dog.", undone: false }] });
    expect(body.nextElementSibling).toBeNull();
    dom.window.close();
  });

  it("shows texts from live events; a saved turn carries none and shows nothing", () => {
    const { window: w, document: d, dom } = bootNote();
    const body = d.getElementById("answer");
    const live = w.App.agentMemory.receive([], { changes: [{ change_id: CHANGE, op: "add", item_id: "m1a2b3c", text: "Likes tea." }] });
    w.App.agentMemory.render(body, { key: "turn", running: true, changes: live });
    expect(body.nextElementSibling.textContent).toContain("Saved: Likes tea.");
    // The stored turn summary has no text (privacy); it never renders a line.
    w.App.agentMemory.render(d.getElementById("answer"), { key: "other", running: true,
      changes: [{ change_id: CHANGE, op: "add", item_id: "m1a2b3c", undone: false }] });
    expect(body.nextElementSibling.querySelectorAll("li")).toHaveLength(0);
    dom.window.close();
  });

  it("stays hidden without changes and merges live events", () => {
    const { window: w, document: d, dom } = bootNote();
    const body = d.getElementById("answer");
    w.App.agentMemory.render(body, { key: "turn", running: true, changes: [] });
    expect(body.nextElementSibling.hidden).toBe(true);
    const list = w.App.agentMemory.receive([], { changes: [{ change_id: CHANGE, op: "add", item_id: "m1a2b3c", text: "Likes tea." }] });
    w.App.agentMemory.receive(list, { changes: [{ change_id: CHANGE, op: "add", item_id: "m1a2b3c", text: "Likes tea." }] });
    expect(list).toHaveLength(1);
    dom.window.close();
  });

  // Settings always open on their first tab (app-ui.js), which is Agent.
  it("Manage memory opens Settings on the Memory tab with the saved list in view", async () => {
    const scrolled = [];
    const { window: w, document: d, dom } = loadScripts(["static/js/modal-dialog.js", "static/app-ui.js", "static/js/agent-memory.js"], {
      body: `
        <button id="editSystemPromptBtn" type="button">Settings</button>
        <dialog id="systemPromptModal">
          <div class="settings-nav" role="tablist">
            <button type="button" class="settings-nav-item" role="tab" id="settingsTabAgent" data-settings-tab="agentSettingsSection">Agent</button>
            <button type="button" class="settings-nav-item" role="tab" id="settingsTabMemory" data-settings-tab="memorySettingsSection">Memory</button>
          </div>
          <div class="settings-body">
            <section id="agentSettingsSection"></section>
            <section id="memorySettingsSection"><div id="memoryItemsSection"></div></section>
          </div>
          <textarea id="systemPromptInput"></textarea>
        </dialog>
        <div><div id="answer"></div></div>`,
      before(win) {
        win.App = { userSettings: { get: () => undefined, onChange() {}, accepts: () => true } };
        win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
        win.Element.prototype.scrollIntoView = function () { scrolled.push(this.id); };
      },
    });
    d.dispatchEvent(new w.Event("DOMContentLoaded"));
    const body = d.getElementById("answer");
    w.App.agentMemory.render(body, { key: "turn", running: true, changes: [
      { change_id: CHANGE, op: "add", item_id: "m1a2b3c", text: "Likes tea.", undone: false }] });
    [...body.nextElementSibling.querySelectorAll("button")].find(button => button.textContent === "Manage memory").click();
    await vi.waitFor(() => expect(scrolled).toContain("memoryItemsSection"));
    expect(d.getElementById("systemPromptModal").open).toBe(true);
    expect(d.getElementById("settingsTabMemory").getAttribute("aria-selected")).toBe("true");
    expect(d.getElementById("memorySettingsSection").hidden).toBe(false);
    expect(d.getElementById("agentSettingsSection").hidden).toBe(true);
    expect(d.activeElement.id).toBe("settingsTabMemory");
    dom.window.close();
  });
});
