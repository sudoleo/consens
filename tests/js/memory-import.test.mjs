/**
 * Import memories (memory-import.js): pasted text, or the earlier note,
 * becomes a checklist; what is kept is saved as one change with one Undo,
 * against the revisions the preview read.
 */
import { describe, expect, it, vi } from "vitest";

import { $, bootPanel, item, profileItems, rows, settle, textsOf, toast, type } from "./helpers/memoryPanel.mjs";

const PASTED = "- Works as a nurse in Hamburg\n- Prefers short answers\n- Likes hiking in the Harz";
const PROPOSALS = [
  { text: "Works as a nurse in Hamburg", group: "role" },
  { text: "Prefers short answers", group: "style" },
  { text: "Likes hiking in the Harz", group: null },
];

const dialog = ctx => $(ctx, "memoryImportDialog");
const proposals = ctx => [...ctx.document.querySelectorAll("#memoryImportList .memory-proposal")];
const step = ctx => dialog(ctx).querySelector(".memory-sheet").dataset.step;

async function preview(ctx, text = PASTED) {
  $(ctx, "memoryImportButton").click();
  await settle();
  type($(ctx, "memoryImportText"), text);
  $(ctx, "memoryImportNext").click();
  await settle();
}

describe("importing pasted text", () => {
  it("opens over Settings with the question to ask, and waits for text", async () => {
    const ctx = await bootPanel({ items: profileItems(), proposals: PROPOSALS });
    $(ctx, "memoryImportButton").click();
    await settle();
    expect(dialog(ctx).open).toBe(true);
    expect(step(ctx)).toBe("paste");
    expect($(ctx, "memoryImportPrompt").textContent).toBe("List everything you remember about me, one fact per line.");
    expect($(ctx, "memoryImportNext").disabled).toBe(true);
    expect(ctx.document.activeElement).toBe($(ctx, "memoryImportText"));
    type($(ctx, "memoryImportText"), "x".repeat(24001));
    expect($(ctx, "memoryImportNext").disabled).toBe(true);
    expect($(ctx, "memoryImportError").textContent).toBe("Paste at most 24,000 characters at a time.");
  });

  it("shows a checklist with groups to change, what was left out and nothing saved yet", async () => {
    const ctx = await bootPanel({ items: profileItems(), proposals: PROPOSALS });
    await preview(ctx);
    expect(ctx.server.last("preview").body).toEqual({ text: PASTED });
    expect(step(ctx)).toBe("choose");
    expect(proposals(ctx).map(row => row.querySelector(".memory-proposal-text").textContent))
      .toEqual(PROPOSALS.map(proposal => proposal.text));
    expect(proposals(ctx).map(row => row.querySelector("select").value)).toEqual(["role", "style", ""]);
    const summary = $(ctx, "memoryImportSummary").textContent;
    expect(summary).toContain("3 suggestions.");
    expect(summary).toContain("1 was already in your memory.");
    expect(summary).toContain("2 passages that look like passwords or keys were left out.");
    expect($(ctx, "memoryImportNext").textContent).toBe("Add 3 memories");
    expect(ctx.server.calls.some(call => call.name === "import")).toBe(false);
  });

  it("saves the ticked ones in their chosen groups as one change, against the preview's revisions", async () => {
    const ctx = await bootPanel({ items: profileItems(), proposals: PROPOSALS });
    await preview(ctx);
    const [first, second, third] = proposals(ctx);
    second.querySelector("input").click();
    third.querySelector("select").value = "focus";
    third.querySelector("select").dispatchEvent(new ctx.window.Event("change"));
    expect($(ctx, "memoryImportNext").textContent).toBe("Add 2 memories");
    expect(first.classList.contains("is-off")).toBe(false);
    $(ctx, "memoryImportNext").click();
    await settle();
    expect(ctx.server.last("import").body).toEqual({
      items: [{ text: "Works as a nurse in Hamburg", group: "role" }, { text: "Likes hiking in the Harz", group: "focus" }],
      expected_revision: 7, clear_note: false,
    });
    expect(dialog(ctx).open).toBe(false);
    expect(textsOf(ctx, "focus")).toContain("Likes hiking in the Harz");
    expect(toast(ctx).querySelector(".toast-text").textContent).toBe("2 memories imported");
    toast(ctx).querySelector(".toast-action").click();
    await settle();
    expect(ctx.server.calls.filter(call => call.name === "undo")).toHaveLength(1);
    expect(rows(ctx).map(row => row.textContent).join(" ")).not.toContain("Likes hiking");
    expect(toast(ctx).querySelector(".toast-text").textContent).toBe("Import undone");
  });

  it("lets only as many be ticked as there is room for", async () => {
    const full = Array.from({ length: 99 }, (_, index) => item(`f${index}`, `Memory ${index}`, "role"));
    const ctx = await bootPanel({ items: full, proposals: PROPOSALS });
    await preview(ctx);
    expect($(ctx, "memoryImportSummary").textContent).toContain("There is room for 1 more memory. Choose the one to keep.");
    const boxes = proposals(ctx).map(row => row.querySelector("input"));
    expect(boxes.map(box => box.checked)).toEqual([true, false, false]);
    expect(boxes.map(box => box.disabled)).toEqual([false, true, true]);
    boxes[0].click();
    expect(boxes.map(box => box.disabled)).toEqual([false, false, false]);
  });

  it("says when everything picked was already saved, without an Undo", async () => {
    const ctx = await bootPanel({ items: [item("x1", "Works as a nurse in Hamburg", "role")],
      proposals: [PROPOSALS[0]] });
    await preview(ctx);
    $(ctx, "memoryImportNext").click();
    await settle();
    expect(toast(ctx).querySelector(".toast-text").textContent).toBe("Nothing new: everything you picked was already saved.");
    expect(toast(ctx).querySelector(".toast-action").hidden).toBe(true);
  });

  it("marks the one suggestion the server refused and keeps the rest", async () => {
    const ctx = await bootPanel({ items: profileItems(), proposals: PROPOSALS });
    await preview(ctx);
    ctx.server.failNext.import = { status: 422, body: { error: "This looks like a password or key, so it isn’t saved.",
      code: "sensitive_secret", index: 1 } };
    $(ctx, "memoryImportNext").click();
    await settle();
    const marked = proposals(ctx)[1];
    expect(marked.classList.contains("is-invalid")).toBe(true);
    expect(marked.querySelector(".memory-proposal-error").textContent).toBe("This looks like a password or key, so it isn’t saved.");
    expect(marked.querySelector("input").checked).toBe(false);
    expect($(ctx, "memoryImportCommitError").textContent).toBe("One suggestion can’t be saved. It is marked below.");
    expect(dialog(ctx).open).toBe(true);
  });

  it("meets a list that changed meanwhile honestly and tries again against the new revision", async () => {
    const ctx = await bootPanel({ items: profileItems(), proposals: PROPOSALS });
    await preview(ctx);
    ctx.server.itemsRevision = 12;
    $(ctx, "memoryImportNext").click();
    await settle();
    expect($(ctx, "memoryImportCommitError").textContent)
      .toBe("Your memory changed while you were choosing. Check your picks and add them again.");
    $(ctx, "memoryImportNext").click();
    await settle();
    expect(ctx.server.last("import").body.expected_revision).toBe(12);
    expect(dialog(ctx).open).toBe(false);
  });

  it("asks for the consent to the AI providers when the server wants it", async () => {
    const ctx = await bootPanel({ items: profileItems(), proposals: PROPOSALS });
    const ensure = vi.fn(async () => true);
    ctx.window.App.aiConsent.ensure = ensure;
    ctx.server.failNext.preview = { status: 403, body: { error: "Agree first.", code: "ai_consent_required" } };
    await preview(ctx);
    expect(ensure).toHaveBeenCalledTimes(2);
    expect(ctx.server.calls.filter(call => call.name === "preview")).toHaveLength(2);
    expect(step(ctx)).toBe("choose");
  });

  it("says a busy reader's sentence and keeps the text", async () => {
    const ctx = await bootPanel({ items: profileItems(), proposals: PROPOSALS });
    ctx.server.failNext.preview = { status: 429, body: { error: "One import is being read already. Try again in a moment.",
      code: "import_limit" } };
    await preview(ctx);
    expect(step(ctx)).toBe("paste");
    expect($(ctx, "memoryImportError").textContent).toBe("One import is being read already. Try again in a moment.");
    expect($(ctx, "memoryImportText").value).toBe(PASTED);
  });

  it("stops waiting with Cancel while the text is read", async () => {
    const ctx = await bootPanel({ items: profileItems(), proposals: PROPOSALS });
    const release = ctx.server.holdNext("preview");
    $(ctx, "memoryImportButton").click();
    await settle();
    type($(ctx, "memoryImportText"), PASTED);
    $(ctx, "memoryImportNext").click();
    await settle();
    expect(step(ctx)).toBe("reading");
    expect($(ctx, "memoryImportNext").disabled).toBe(true);
    $(ctx, "memoryImportBack").click();
    expect(step(ctx)).toBe("paste");
    release();
    await settle();
    expect(step(ctx)).toBe("paste");
  });
});

describe("turning the earlier note into memories", () => {
  it("reads the note on the server, clears it with the import and brings it back with Undo", async () => {
    const ctx = await bootPanel({ items: profileItems(), notes: "I am a nurse.\nShort answers." });
    $(ctx, "memoryNoteImport").click();
    await settle();
    expect(ctx.server.last("preview").body).toEqual({ source: "note" });
    expect($(ctx, "memoryImportTitle").textContent).toBe("Turn your note into memories");
    expect($(ctx, "memoryImportNoteLine").hidden).toBe(false);
    $(ctx, "memoryImportNext").click();
    await settle();
    expect(ctx.server.last("import").body).toMatchObject({ clear_note: true, expected_revision: 7, expected_memory_revision: 3 });
    expect($(ctx, "memoryNoteCard").hidden).toBe(true);
    toast(ctx).querySelector(".toast-action").click();
    await settle();
    // The undo answers without the profile: the panel reads it for the note.
    const undone = ctx.server.calls.findIndex(call => call.name === "undo");
    expect(ctx.server.calls.slice(undone).some(call => call.name === "memory" && call.method === "GET")).toBe(true);
    expect($(ctx, "memoryNoteCard").hidden).toBe(false);
  });

  it("says so when the note changed since it was read", async () => {
    const ctx = await bootPanel({ items: profileItems(), notes: "I am a nurse." });
    $(ctx, "memoryNoteImport").click();
    await settle();
    ctx.server.revision = 8;
    $(ctx, "memoryImportNext").click();
    await settle();
    expect($(ctx, "memoryImportCommitError").textContent)
      .toBe("Your note changed in the meantime. Close this and turn it into memories again to see what it says now.");
  });
});
