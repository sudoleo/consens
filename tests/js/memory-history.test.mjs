/**
 * Settings › Memory › Recently changed (memory-history.js): read when it
 * first opens, who changed what and when, a changed sentence as a diff, and
 * Undo only where the server says it still works.
 */
import { describe, expect, it } from "vitest";

import { $, bootPanel, profileItems, rows, settle } from "./helpers/memoryPanel.mjs";

const allTexts = ctx => rows(ctx).map(row => row.querySelector(".memory-text").textContent);

const at = hours => new Date(Date.now() - hours * 3600000).toISOString();

function changes() {
  return [
    { id: "c-agent", at: at(3), source: "agent", undone: false, undoable: true,
      ops: [{ op: "add", item_id: "m05", before: null, after: { text: "Has a cat called Miso", group: null } }] },
    { id: "c-edit", at: at(5), source: "edit", undone: false, undoable: true,
      ops: [{ op: "update", item_id: "m02", before: { text: "Works night shifts", group: "role" },
        after: { text: "Works night shifts, usually three in a row", group: "role" } }] },
    { id: "c-review", at: at(26), source: "review", undone: false, undoable: false,
      ops: [
        { op: "update", item_id: "m03", before: { text: "Writing a thesis", group: null },
          after: { text: "Writing a thesis", group: "focus" } },
        { op: "delete", item_id: "m99", before: { text: "Is preparing for an exam in March", group: "focus" }, after: null },
      ] },
    { id: "c-import", at: at(50), source: "import", undone: true, undoable: false, note_cleared: true,
      ops: [{ op: "add", item_id: "i1", before: null, after: { text: "Prefers tea", group: "style" } }] },
  ];
}

// Setting `open` fires the element's own toggle event, as a click does.
const open = async ctx => {
  $(ctx, "memoryChanges").open = true;
  await settle();
};
const entry = (ctx, id) => ctx.document.querySelector(`.memory-change[data-change-id="${id}"]`);

describe("Recently changed", () => {
  it("is read only when it opens, and once", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: changes() });
    expect(ctx.server.calls.some(call => call.name === "changes")).toBe(false);
    expect($(ctx, "memoryReviewLine")).toBeNull();
    await open(ctx);
    expect(ctx.server.calls.filter(call => call.name === "changes")).toHaveLength(1);
    $(ctx, "memoryChanges").open = false;
    await settle();
    await open(ctx);
    expect(ctx.server.calls.filter(call => call.name === "changes")).toHaveLength(1);
  });

  it("names who made each change and when", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: changes() });
    await open(ctx);
    const sources = [...ctx.document.querySelectorAll(".memory-change-source")].map(node => node.textContent);
    expect(sources).toEqual(["Agent", "You, from a chat", "Daily tidy-up", "Import"]);
    const when = entry(ctx, "c-agent").querySelector("time");
    expect(when.dateTime).toBe(ctx.server.changes[0].at);
    expect(when.textContent).toBeTruthy();
  });

  it("shows a changed sentence as a word diff, readable whole to a screen reader", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: changes() });
    await open(ctx);
    const diff = entry(ctx, "c-edit").querySelector(".memory-diff");
    expect(diff.classList.contains("is-rewrite")).toBe(false);
    expect([...diff.querySelectorAll("ins")].map(node => node.textContent).join("")).toBe(", usually three in a row");
    expect(diff.querySelector("del")).toBeNull();
    expect(diff.querySelector(".visually-hidden").textContent)
      .toBe("Before: Works night shifts After: Works night shifts, usually three in a row");
    expect(entry(ctx, "c-edit").querySelector(".memory-op-verb").textContent).toBe("Changed");
  });

  it("shows a move as from → to and a deletion struck through", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: changes() });
    await open(ctx);
    const [move, removal] = entry(ctx, "c-review").querySelectorAll(".memory-op");
    expect(move.dataset.op).toBe("move");
    expect(move.querySelector(".visually-hidden").textContent).toBe("From Not sorted yet to What you work on");
    expect(removal.dataset.op).toBe("delete");
    expect(removal.querySelector("del").textContent).toBe("Is preparing for an exam in March");
  });

  it("offers Undo only where the server says it still works", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: changes() });
    await open(ctx);
    expect(entry(ctx, "c-agent").querySelector(".memory-change-undo")).toBeTruthy();
    expect(entry(ctx, "c-edit").querySelector(".memory-change-undo").getAttribute("aria-label"))
      .toBe("Undo this change from a chat");
    expect(entry(ctx, "c-review").querySelector(".memory-change-undo")).toBeNull();
    expect(entry(ctx, "c-import").querySelector(".memory-change-undo")).toBeNull();
    expect(entry(ctx, "c-import").classList.contains("is-undone")).toBe(true);
    expect(entry(ctx, "c-import").textContent).toContain("Undone");
    expect(entry(ctx, "c-import").querySelector(".memory-change-note").textContent).toBe("Your earlier note came back with Undo.");
  });

  it("undoes a change, refreshes the list and keeps the focus on that change", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: changes() });
    await open(ctx);
    const undo = entry(ctx, "c-agent").querySelector(".memory-change-undo");
    undo.focus();
    undo.click();
    await settle();
    expect(ctx.server.last("undo").url).toBe("/api/my/memory/changes/c-agent/undo");
    expect(allTexts(ctx)).not.toContain("Has a cat called Miso");
    expect(entry(ctx, "c-agent").classList.contains("is-undone")).toBe(true);
    expect(ctx.document.activeElement).toBe(entry(ctx, "c-agent"));
  });

  it("says inline when an Undo is refused", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: changes() });
    await open(ctx);
    ctx.server.failNext.undo = { status: 409, body: { error: "This memory was changed again afterwards, so it can no longer be undone here.", code: "undo_conflict" } };
    entry(ctx, "c-agent").querySelector(".memory-change-undo").click();
    await settle();
    expect(entry(ctx, "c-agent").querySelector(".memory-change-error").textContent)
      .toBe("This memory was changed again afterwards, so it can no longer be undone here.");
  });

  it("reads again when the list changes while it is open", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: changes() });
    await open(ctx);
    ctx.server.changes.unshift({ id: "c-new", at: at(0), source: "user", undone: false, undoable: true,
      ops: [{ op: "add", item_id: "x", before: null, after: { text: "New", group: "role" } }] });
    ctx.server.itemsRevision += 1;
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await settle();
    expect(entry(ctx, "c-new")).toBeTruthy();
  });

  it("says when there was nothing, and offers another try after a failed read", async () => {
    const ctx = await bootPanel({ items: profileItems(), changes: [] });
    ctx.server.failNext.changes = { status: 503, body: { error: "Memory is unavailable right now." } };
    await open(ctx);
    const retry = $(ctx, "memoryChangesBody").querySelector("button");
    expect(retry.textContent).toBe("Try again");
    retry.click();
    await settle();
    expect($(ctx, "memoryChangesBody").textContent).toBe("No changes in the last 30 days.");
  });

  it("diffs words and punctuation apart", async () => {
    const ctx = await bootPanel({ items: [] }, { open: false });
    const parts = ctx.window.App.memoryHistory.diff("Lives in Berlin.", "Lives in Hamburg.");
    expect(parts).toEqual([
      { kind: "same", text: "Lives in " }, { kind: "del", text: "Berlin" }, { kind: "ins", text: "Hamburg" },
      { kind: "same", text: "." },
    ]);
  });
});
