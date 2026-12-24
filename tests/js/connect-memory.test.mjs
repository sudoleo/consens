/**
 * What the AI of a chat on the user's computer changed in their memory, under
 * its answer (agent-memory.js, connect-memory.js): the answer names only which
 * changes, the account says what they are and how they stand.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";
import { ENGLISH_QUESTION, GERMAN_SCRIPTS, settleGerman, useGerman } from "./helpers/german.mjs";

const ONE = "0123456789abcdef", TWO = "fedcba9876543210";
const ref = (change_id, op = "add", item_id = "m1a2b3c") => ({ change_id, op, item_id });
const entry = (id, text, more = {}) => ({ id, source: "agent", undone: false, undoable: true, ops: [{ op: "add", item_id: "m1a2b3c", before: null, after: { text, group: "" } }], ...more });

const contexts = [];
afterEach(() => { vi.useRealTimers(); contexts.splice(0).forEach(ctx => ctx.window.close()); });

function boot(changes, { german = false } = {}) {
  const log = { changes, calls: [], status: 200, wait: null };
  const ctx = loadScripts([...(german ? GERMAN_SCRIPTS : []), "static/js/agent-memory.js", "static/js/connect-memory.js"], {
    body: '<div><div id="one"></div></div><div><div id="two"></div></div>',
    before(w) {
      if (german) useGerman(w);
      w.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      w.fetch = vi.fn(async (url, options = {}) => {
        log.calls.push(`${options.method || "GET"} ${url}`);
        await log.wait;
        const undo = /changes\/([0-9a-f]{16})\/undo$/.exec(url);
        if (undo) log.changes = log.changes.map(change => (change.id === undo[1] ? { ...change, undone: true, undoable: false } : change));
        return { ok: log.status === 200, status: log.status, json: async () => (undo ? { status: "success" } : { changes: log.changes }) };
      });
    },
  });
  contexts.push(ctx);
  const { window: w, document: d } = ctx;
  w.App.readJson ||= response => response.json();
  w.App.httpError ||= () => new Error("no");
  w.App.userError ||= (_error, { fallback }) => fallback;
  w.App.later = { load: async () => true };
  const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); };
  const render = async (options, id = "one") => { w.App.agentMemory.render(d.getElementById(id), { plan: true, ...options }); await settle(); };
  const note = (id = "one") => { const found = d.getElementById(id).nextElementSibling; return found && !found.hidden ? found : null; };
  const button = name => [...note().querySelectorAll("button")].find(one => one.textContent === name && !one.hidden);
  return { w, d, log, render, note, button, settle };
}

describe("under a finished answer of a chat on the user's computer", () => {
  it("stands what was saved, in the account's words, with Undo and a way to the memory", async () => {
    const { render, note, button, log } = boot([entry(ONE, "Isst kein Fleisch")]);
    await render({ key: "chat:turn", changes: [{ ...ref(ONE), text: "Something the computer says" }] });
    expect(note().querySelector("li").textContent).toBe("Saved: Isst kein Fleisch");
    expect(note().querySelector(".agent-memory-title").textContent).toBe("Memory updated");
    expect(button("Undo") && button("Manage memory")).toBeTruthy();
    expect(log.calls).toEqual(["GET /api/my/memory/changes"]);
  });

  it("is undone there, once, and shows it", async () => {
    const { render, note, button, settle, log } = boot([entry(ONE, "Isst kein Fleisch"), entry(TWO, "Wohnt in Bremen")]);
    await render({ key: "k", changes: [ref(TWO), ref(ONE)] });
    button("Undo").click();
    await settle();
    await settle();
    expect(log.calls.filter(call => call.startsWith("POST"))).toEqual([ONE, TWO].map(id => `POST /api/my/memory/changes/${id}/undo`));
    expect(note().querySelector(".agent-memory-title").textContent).toBe("Memory change undone");
    expect(note().querySelectorAll("li.is-undone")).toHaveLength(2);
    expect(button("Undo")).toBeUndefined();
  });

  it("shows after a reload what was undone elsewhere, and no Undo for what has changed since", async () => {
    const { render, note, button } = boot([entry(ONE, "Isst kein Fleisch", { undone: true, undoable: false }), entry(TWO, "Wohnt in Bremen", { undoable: false })]);
    await render({ key: "k", changes: [ref(ONE)] });
    expect(note().querySelector(".agent-memory-title").textContent).toBe("Memory change undone");
    expect(note().querySelector("li.is-undone s").textContent).toBe("Isst kein Fleisch");
    await render({ key: "l", changes: [ref(TWO)] });
    expect(note().querySelector(".agent-memory-title").textContent).toBe("Memory updated");
    expect(button("Undo")).toBeUndefined();
  });

  it("shows nothing for a change that is gone, for one that is no agent's, and for broken ones", async () => {
    const { render, note, log } = boot([entry(TWO, "Selbst importiert", { source: "import" })]);
    for (const changes of [[ref(ONE)], [ref(TWO)], "x", [null, { change_id: "../x", op: "add" }], undefined]) {
      await render({ key: "k", changes });
      expect(note()).toBe(null);
    }
    await render({ key: "k", changes: [ref(ONE)] });
    expect(log.calls).toHaveLength(2);
  });

  it("follows the memory when it changes in this page, or on another device while it was away", async () => {
    const { w, d, render, note, settle, log } = boot([entry(ONE, "Isst kein Fleisch")]);
    await render({ key: "k", changes: [ref(ONE)] });
    log.changes = [entry(ONE, "Isst kein Fleisch", { undone: true })];
    w.dispatchEvent(new w.CustomEvent("consensio:memory-changed"));
    await settle();
    expect(note().querySelector("li.is-undone")).toBeTruthy();
    log.changes = [entry(ONE, "Isst kein Fleisch")];
    const now = w.Date.now();
    w.Date.now = () => now + 60000;
    d.dispatchEvent(new w.Event("visibilitychange"));
    await settle();
    expect(note().querySelector("li.is-undone")).toBe(null);
  });

  it("many answers of a chat are one look into the account", async () => {
    const { w, d, note, settle, log } = boot([entry(ONE, "Eins"), entry(TWO, "Zwei")]);
    w.App.agentMemory.render(d.getElementById("one"), { plan: true, key: "1", changes: [ref(ONE)] });
    w.App.agentMemory.render(d.getElementById("two"), { plan: true, key: "2", changes: [ref(TWO)] });
    await settle();
    expect([note("one"), note("two")].map(one => one.querySelector("li").textContent)).toEqual(["Saved: Eins", "Saved: Zwei"]);
    expect(log.calls).toHaveLength(1);
  });

  it("a slow look never lands under another answer or in another account", async () => {
    const { w, d, note, render, settle, log } = boot([entry(ONE, "Isst kein Fleisch")]);
    let go;
    log.wait = new Promise(resolve => { go = resolve; });
    await render({ key: "k", changes: [ref(ONE)] });
    await render({ key: "another chat", changes: [] });
    await render({ key: "k", changes: [ref(ONE)] }, "two");
    w.auth.currentUser = { uid: "u2", getIdToken: async () => "token" };
    go();
    await settle();
    expect([note("one"), note("two"), d.querySelectorAll(".agent-memory-note").length]).toEqual([null, null, 0]);
  });

  it("while the account cannot be read, what stands there stays", async () => {
    const { w, render, note, settle, log } = boot([entry(ONE, "Isst kein Fleisch")]);
    await render({ key: "run", running: true, changes: [ref(ONE)] });
    const drawn = note();
    log.status = 503;
    w.dispatchEvent(new w.CustomEvent("consensio:memory-changed"));
    await render({ key: "chat:turn", changes: [ref(ONE)] });
    await settle();
    expect(note()).toBe(drawn);
    expect(note().textContent).toContain("Isst kein Fleisch");
    expect(log.calls).toHaveLength(2);
  });

  it("stands from the change on and does not move when the answer ends; consens' own agent keeps none", async () => {
    const { w, d, render, note, settle } = boot([entry(ONE, "Isst kein Fleisch")]);
    const live = w.App.agentMemory.receive([], { changes: [ref(ONE)] });
    expect(live).toHaveLength(1);
    await render({ key: "run", running: true, changes: live });
    const drawn = note();
    w.App.agentMemory.render(d.getElementById("one"), { plan: true, key: "chat:turn", changes: [ref(ONE)] });
    expect(note()).toBe(drawn);
    await settle();
    expect(note()).toBe(drawn);
    await render({ key: "run", running: true, changes: [] });
    expect(note()).toBe(null);
    await render({ plan: false, key: "own", changes: [ref(ONE)] });
    expect(note()).toBe(null);
  });

  it("speaks German around the user's own words", async () => {
    const { w, render, note } = boot([entry(ONE, ENGLISH_QUESTION)], { german: true });
    await render({ key: "k", changes: [ref(ONE)] });
    await settleGerman(w);
    expect(note().querySelector("li").textContent).toContain(ENGLISH_QUESTION);
    expect(note().textContent).not.toMatch(/Memory updated|Saved|Undo|Manage/);
  });
});
