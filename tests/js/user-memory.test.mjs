/**
 * Settings › Memory as one profile (user-memory.js): the switches, the
 * groups, editing in place, the "···" menu, search, the empty and paused
 * states, the leftovers of the old profile, export, and the contract
 * window.App.userMemory keeps for the rest of the app.
 *
 * The markup is the shipped template (helpers/memoryPanel.mjs); the server a
 * stateful double of the memory API.
 */
import { describe, expect, it, vi } from "vitest";

import { expectWordSelection } from "./helpers/composition.mjs";
import {
  $, answerConfirm, bootPanel, item, key, manyItems, profileItems, rowOf, rows, sectionOf, settle, textsOf, toast, type,
} from "./helpers/memoryPanel.mjs";

describe("the switches", () => {
  it("send only the fields of the interface, against the loaded revision", async () => {
    const ctx = await bootPanel({ items: profileItems(), fields: { role: "Anaesthetist" } });
    const box = $(ctx, "memoryEnabledSwitch");
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new ctx.window.Event("change"));
    await settle();
    const put = ctx.server.last("memory");
    expect(put.method).toBe("PUT");
    expect(Object.keys(put.body).sort()).toEqual(
      ["auto_memory", "constraints", "enabled", "expected_revision", "focus", "notes", "role", "style"]);
    expect(put.body).toMatchObject({ enabled: false, role: "Anaesthetist", expected_revision: 3 });
    expect(box.checked).toBe(false);
  });

  it("shows the pause on the whole panel and lifts it again", async () => {
    const ctx = await bootPanel({ items: profileItems(), enabled: false });
    const panel = $(ctx, "memorySettingsSection");
    expect(panel.classList.contains("is-paused")).toBe(true);
    expect($(ctx, "memoryPausedNote").hidden).toBe(false);
    // Paused, the list stays readable and editable.
    expect(rows(ctx)).toHaveLength(5);
    const box = $(ctx, "memoryEnabledSwitch");
    box.checked = true;
    box.dispatchEvent(new ctx.window.Event("change"));
    await settle();
    expect(panel.classList.contains("is-paused")).toBe(false);
    expect($(ctx, "memoryPausedNote").hidden).toBe(true);
  });

  it("keeps the newer pause when a previous read arrives late", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const memory = ctx.window.App.userMemory;
    const release = ctx.server.holdNext("memory");
    const older = memory.load(true);
    await settle();
    ctx.server.profile.enabled = false;
    ctx.server.revision += 1;
    await memory.load(true);
    release();
    await older;
    expect($(ctx, "memoryEnabledSwitch").checked).toBe(false);
    expect(memory.snapshot().revision).toBe(ctx.server.revision);
  });

  it("does not announce a pause superseded before the save response arrives", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const release = ctx.server.holdNext("memory");
    $(ctx, "memoryEnabledSwitch").click();
    await settle();
    expect(ctx.server.profile.enabled).toBe(false);
    ctx.server.profile.enabled = true;
    ctx.server.revision += 1;
    await ctx.window.App.userMemory.reload();
    release();
    await settle();
    expect($(ctx, "memoryEnabledSwitch").checked).toBe(true);
    expect($(ctx, "memoryStatus").textContent).not.toContain("Memory paused");
  });

  it("keeps the retry button when the read after a switch conflict fails", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    ctx.server.revision += 1;
    const release = ctx.server.holdNext("memory");
    $(ctx, "memoryEnabledSwitch").click();
    await settle();
    ctx.server.failNext.memory = { status: 503, body: { error: "Unavailable" } };
    release();
    await settle();
    const retry = $(ctx, "memoryStatus").querySelector("[data-memory-retry]");
    expect(retry).toBeTruthy();
    retry.click();
    await settle();
    expect(ctx.window.App.userMemory.snapshot().revision).toBe(ctx.server.revision);
  });

  it("offers another read when the memory could not be loaded", async () => {
    const ctx = await bootPanel({ items: profileItems() }, { open: false });
    ctx.server.failNext.memory = { status: 503, body: { error: "Memory is unavailable right now.", code: "unavailable" } };
    $(ctx, "editSystemPromptBtn").click();
    await settle();
    const retry = $(ctx, "memoryStatus").querySelector("[data-memory-retry]");
    expect(retry).toBeTruthy();
    expect($(ctx, "memoryEnabledSwitch").disabled).toBe(true);
    retry.click();
    await settle();
    expect(rows(ctx)).toHaveLength(5);
    expect($(ctx, "memoryStatus").querySelector("[data-memory-retry]")).toBeNull();
  });
});

describe("the groups", () => {
  it("puts each memory in its group, newest first, and the unsorted ones last", async () => {
    const ctx = await bootPanel({ items: [...profileItems(), item("m06", "Learning Python", "focus", { days: 1 })] });
    const groups = [...ctx.document.querySelectorAll("#memoryItemsList .memory-group")].map(node => node.dataset.group);
    expect(groups).toEqual(["role", "focus", "style", "constraints", "unsorted"]);
    expect(textsOf(ctx, "role")).toEqual(["Works night shifts, usually three in a row", "Nurse on a cardiology ward in Hamburg"]);
    expect(textsOf(ctx, "focus")).toEqual(["Learning Python", "Writing a master’s thesis on sleep and shift work"]);
    expect(textsOf(ctx, "unsorted")).toEqual(["Has a cat called Miso"]);
    // Titles are headings, each list named by its title.
    const role = sectionOf(ctx, "role");
    expect(role.querySelector("h4").textContent).toBe("Who you are");
    expect(role.querySelector("ul").getAttribute("aria-labelledby")).toBe(role.querySelector("h4").id);
    expect(rowOf(ctx, "m02").querySelector(".memory-row-meta").textContent).toContain("Saved by Agent");
  });

  it("keeps an empty group in view, light, with its own way to add", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const constraints = sectionOf(ctx, "constraints");
    expect(constraints.classList.contains("is-empty")).toBe(true);
    const add = constraints.querySelector(".memory-add");
    expect(add.textContent).toContain("Units, sources, things to avoid");
    expect(add.getAttribute("aria-label")).toBe("Add to Things that always apply");
    // No unsorted memories, no unsorted group.
    const ctx2 = await bootPanel({ items: profileItems().filter(entry => entry.group) });
    expect(sectionOf(ctx2, "unsorted")).toBeNull();
  });

  it("adds a memory to the group whose Add was pressed, and keeps the field open for the next", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    sectionOf(ctx, "style").querySelector(".memory-add").click();
    const form = $(ctx, "memoryItemAddForm");
    expect(form.hidden).toBe(false);
    expect(sectionOf(ctx, "style").contains(form)).toBe(true);
    expect(ctx.document.activeElement).toBe($(ctx, "memoryItemInput"));
    type($(ctx, "memoryItemInput"), "Tables over prose");
    expectWordSelection($(ctx, "memoryItemInput"));
    key($(ctx, "memoryItemInput"), "Enter");
    await settle();
    expect(ctx.server.last("items").body).toEqual({
      changes: [{ op: "add", text: "Tables over prose", group: "style" }], expected_revision: 7 });
    expect(textsOf(ctx, "style")[0]).toBe("Tables over prose");
    expect(rows(ctx).find(row => row.textContent.includes("Tables over prose")).classList.contains("is-new")).toBe(true);
    expect($(ctx, "memoryItemInput").value).toBe("");
    expect(form.hidden).toBe(false);
    // Escape closes it and gives the focus back to the group's Add.
    key($(ctx, "memoryItemInput"), "Escape");
    await settle();
    expect(form.hidden).toBe(true);
    expect(ctx.document.activeElement).toBe(sectionOf(ctx, "style").querySelector(".memory-add"));
  });

  it("says when memory is full, in the field that was typed in", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    ctx.server.failNext.items = { status: 409, body: { error: "Memory is full (100 memories).", code: "memory_full" } };
    sectionOf(ctx, "role").querySelector(".memory-add").click();
    type($(ctx, "memoryItemInput"), "One more");
    key($(ctx, "memoryItemInput"), "Enter");
    await settle();
    const note = $(ctx, "memoryItemAddForm").querySelector(".memory-edit-note");
    expect(note.textContent).toBe("Memory is full: 100 memories. Delete one to make room.");
    expect(note.dataset.tone).toBe("error");
    expect($(ctx, "memoryItemInput").value).toBe("One more");
  });
});

describe("editing in place", () => {
  const open = (ctx, id) => {
    rowOf(ctx, id).querySelector(".memory-row-text").click();
    return rowOf(ctx, id).querySelector("textarea");
  };

  it("saves with Enter and puts the focus back on the row", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const field = open(ctx, "m01");
    expect(field.value).toBe("Nurse on a cardiology ward in Hamburg");
    expect(ctx.document.activeElement).toBe(field);
    type(field, "Nurse on a cardiology ward in Hamburg, mostly paediatrics");
    key(field, "Enter");
    await settle();
    expect(ctx.server.last("items").body.changes).toEqual(
      [{ op: "update", id: "m01", text: "Nurse on a cardiology ward in Hamburg, mostly paediatrics" }]);
    expect(rowOf(ctx, "m01").classList.contains("is-editing")).toBe(false);
    expect(rowOf(ctx, "m01").querySelector(".memory-text").textContent).toContain("mostly paediatrics");
    expect(ctx.document.activeElement).toBe(rowOf(ctx, "m01").querySelector(".memory-row-text"));
  });

  it("cancels with Escape, and Escape goes no further than the edit", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const field = open(ctx, "m01");
    type(field, "Something else");
    expectWordSelection(field);
    const event = key(field, "Escape");
    expect(event.defaultPrevented).toBe(true);
    await settle();
    expect(rowOf(ctx, "m01").querySelector(".memory-text").textContent).toBe("Nurse on a cardiology ward in Hamburg");
    expect(ctx.server.calls.some(call => call.name === "items")).toBe(false);
    expect(ctx.document.activeElement).toBe(rowOf(ctx, "m01").querySelector(".memory-row-text"));
  });

  it("never deletes a memory whose text was emptied", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const field = open(ctx, "m01");
    type(field, "   ");
    key(field, "Enter");
    await settle();
    expect(ctx.server.calls.some(call => call.name === "items")).toBe(false);
    expect(rowOf(ctx, "m01").querySelector("[data-edit='save']").disabled).toBe(true);
    expect(rowOf(ctx, "m01").classList.contains("is-editing")).toBe(true);
  });

  it("respects a selection made before the editor's first frame", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const frames = [];
    ctx.window.requestAnimationFrame = fn => frames.push(fn);
    const field = open(ctx, "m01");
    field.focus();
    field.select();
    frames.forEach(fn => fn(0));
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
  });

  it("keeps what is typed, the caret and the focus when Agent changes the list meanwhile", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const field = open(ctx, "m01");
    type(field, "Nurse in Hamburg");
    field.setSelectionRange(5, 5);
    ctx.server.items.push(item("m09", "Saved by a run in another tab", "role", { origin: "agent", days: 0 }));
    ctx.server.itemsRevision += 1;
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await settle();
    const again = rowOf(ctx, "m01").querySelector("textarea");
    expect(again).toBe(field);
    expect(again.value).toBe("Nurse in Hamburg");
    expect(ctx.document.activeElement).toBe(again);
    expect(again.selectionStart).toBe(5);
    expect(textsOf(ctx, "role")[0]).toBe("Saved by a run in another tab");
  });

  it.each([false, true])("protects a background correction when the editor has a draft: %s", async changed => {
    const ctx = await bootPanel({ items: profileItems() });
    const field = open(ctx, "m01");
    if (changed) type(field, "Nurse in Hamburg");
    ctx.server.items.find(entry => entry.id === "m01").text = "Nurse in Berlin";
    ctx.server.itemsRevision += 1;
    await ctx.window.App.userMemory.reload();
    key(field, "Enter");
    await settle();
    expect(ctx.server.last("items")).toBeUndefined();
    if (changed) {
      expect(rowOf(ctx, "m01").querySelector(".memory-edit-note").textContent).toContain("Memory changed");
      expect(field.value).toBe("Nurse in Hamburg");
      key(field, "Enter");
      await settle();
    }
    expect(rowOf(ctx, "m01").querySelector(".memory-text").textContent).toBe(changed ? "Nurse in Hamburg" : "Nurse in Berlin");
  });

  it("reloads the list on a conflict and keeps the edit open with its text", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const field = open(ctx, "m01");
    type(field, "Nurse in Hamburg");
    ctx.server.itemsRevision = 9;
    key(field, "Enter");
    await settle();
    const note = rowOf(ctx, "m01").querySelector(".memory-edit-note");
    expect(note.textContent).toBe("Memory changed in the meantime. The list was reloaded; please try again.");
    expect(rowOf(ctx, "m01").querySelector("textarea").value).toBe("Nurse in Hamburg");
    // The next try is against the newer list.
    key(rowOf(ctx, "m01").querySelector("textarea"), "Enter");
    await settle();
    expect(ctx.server.last("items").body.expected_revision).toBe(9);
    expect(rowOf(ctx, "m01").querySelector(".memory-text").textContent).toBe("Nurse in Hamburg");
  });

  it("reports a failed conflict read beside the draft instead of claiming the list was reloaded", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const field = open(ctx, "m01");
    type(field, "Nurse in Hamburg");
    ctx.server.itemsRevision += 1;
    ctx.server.failNext.memory = { status: 503, body: { error: "Unavailable" } };
    key(field, "Enter");
    await settle();
    expect(rowOf(ctx, "m01").querySelector(".memory-edit-note").textContent).toBe("Something went wrong on our side. Try again in a moment.");
    expect(field.value).toBe("Nurse in Hamburg");
    await ctx.window.App.userMemory.reload();
    key(field, "Enter");
    await settle();
    expect(rowOf(ctx, "m01").querySelector(".memory-text").textContent).toBe("Nurse in Hamburg");
  });

  it("keeps a draft when the other tab deleted the last memory, without restoring it automatically", async () => {
    const ctx = await bootPanel({ items: [item("m01", "Short answers", "style")] });
    const field = open(ctx, "m01");
    type(field, "Short answers with examples");
    ctx.server.items = [];
    ctx.server.itemsRevision += 1;
    key(field, "Enter");
    await settle();
    const draft = $(ctx, "memoryItemInput");
    expect(draft.value).toBe("Short answers with examples");
    expect($(ctx, "memoryItemAddForm").hidden).toBe(false);
    expect(ctx.document.activeElement).toBe(draft);
    expect(ctx.server.items).toHaveLength(0);
    expect($(ctx, "memoryItemAddForm").querySelector(".memory-edit-note").textContent).toContain("deleted");
    key(draft, "Enter");
    await settle();
    expect(ctx.server.items).toHaveLength(1);
    expect(ctx.server.items[0]).toMatchObject({ text: "Short answers with examples", group: "style" });
  });

  it("closes a remotely deleted row without opening an unchanged draft", async () => {
    const ctx = await bootPanel({ items: [item("m01", "Short answers", "style")] });
    open(ctx, "m01");
    ctx.server.items = [];
    ctx.server.itemsRevision += 1;
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await settle();
    expect($(ctx, "memoryItemAddForm").hidden).toBe(true);
    expect($(ctx, "memorySettingsSection").dataset.state).toBe("empty");
  });

  it("gives a refused save its focus back once, never on a later redraw", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const field = open(ctx, "m01");
    type(field, "Nurse in Hamburg");
    ctx.server.failNext.items = { status: 500, body: { error: "Internal Server Error" } };
    key(field, "Enter");
    field.blur();
    await settle();
    expect(ctx.document.activeElement).toBe(rowOf(ctx, "m01").querySelector("textarea"));
    $(ctx, "clearMemoryItemsBtn").focus();
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await settle();
    expect(ctx.document.activeElement).toBe($(ctx, "clearMemoryItemsBtn"));
  });

  it("opens a new edit with the saved text, not an abandoned one", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    type(open(ctx, "m01"), "Abandoned");
    key(rowOf(ctx, "m01").querySelector("textarea"), "Escape");
    await settle();
    expect(open(ctx, "m01").value).toBe("Nurse on a cardiology ward in Hamburg");
  });
});

describe("the ··· menu", () => {
  const menu = ctx => ctx.document.querySelector(".memory-menu:not(.is-leaving)");
  const openMenu = (ctx, id) => {
    const more = rowOf(ctx, id).querySelector(".memory-row-more");
    more.click();
    return more;
  };

  it("is a menu inside the Settings dialog with Move to and Delete", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const more = openMenu(ctx, "m01");
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(more.getAttribute("aria-label")).toBe("Options for memory: Nurse on a cardiology ward in Hamburg");
    expect(menu(ctx).getAttribute("role")).toBe("menu");
    expect(menu(ctx).parentElement.id).toBe("systemPromptModal");
    expect([...menu(ctx).querySelectorAll("[role='menuitem']")].map(node => node.textContent)).toEqual(["Move to…", "Delete"]);
  });

  it("moves a memory to another group with one Undo", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    openMenu(ctx, "m01");
    menu(ctx).querySelector("[data-action='move']").click();
    const choices = [...menu(ctx).querySelectorAll("[data-action='group']")].map(node => node.textContent);
    expect(choices).toEqual(["What you work on", "How you want answers", "Things that always apply"]);
    menu(ctx).querySelector("[data-group='constraints']").click();
    await settle();
    expect(ctx.server.last("items").body.changes).toEqual([{ op: "update", id: "m01", group: "constraints" }]);
    expect(textsOf(ctx, "constraints")).toEqual(["Nurse on a cardiology ward in Hamburg"]);
    expect(textsOf(ctx, "role")).not.toContain("Nurse on a cardiology ward in Hamburg");
    expect(toast(ctx).querySelector(".toast-text").textContent).toBe("Moved to Things that always apply");
    toast(ctx).querySelector(".toast-action").click();
    await settle();
    expect(ctx.server.last("undo").url).toBe("/api/my/memory/changes/c1/undo");
    expect(textsOf(ctx, "role")).toContain("Nurse on a cardiology ward in Hamburg");
  });

  it("deletes with the toast Memory deleted · Undo, and Undo brings it back", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    openMenu(ctx, "m02");
    menu(ctx).querySelector("[data-action='delete']").click();
    await settle();
    expect(ctx.server.last("items").body.changes).toEqual([{ op: "delete", id: "m02" }]);
    expect(textsOf(ctx, "role")).not.toContain("Works night shifts, usually three in a row");
    expect(toast(ctx).querySelector(".toast-text").textContent).toBe("Memory deleted");
    expect(toast(ctx).querySelector(".toast-action").textContent).toBe("Undo");
    toast(ctx).querySelector(".toast-action").click();
    await settle();
    expect(textsOf(ctx, "role")).toContain("Works night shifts, usually three in a row");
    expect(toast(ctx).querySelector(".toast-text").textContent).toBe("Memory restored");
  });

  it("follows its ··· while the list scrolls, and closes once that is out of view", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const more = openMenu(ctx, "m01");
    const body = ctx.document.querySelector(".settings-body");
    body.getBoundingClientRect = () => ({ top: 0, bottom: 800, left: 0, right: 600 });
    const at = top => { more.getBoundingClientRect = () => ({ top, bottom: top + 32, left: 500, right: 532 }); };
    // A scroll still settling when the menu opened leaves it open.
    at(300);
    body.dispatchEvent(new ctx.window.Event("scroll"));
    expect(menu(ctx)).toBeTruthy();
    expect(menu(ctx).style.top).toBe("336px");
    at(820);
    body.dispatchEvent(new ctx.window.Event("scroll"));
    await settle();
    expect(menu(ctx)).toBeNull();
    expect(more.getAttribute("aria-expanded")).toBe("false");
  });

  it("works from the keyboard and gives the focus back on Escape", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const more = rowOf(ctx, "m01").querySelector(".memory-row-more");
    more.focus();
    more.dispatchEvent(new ctx.window.MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(ctx.document.activeElement.textContent).toBe("Move to…");
    key(ctx.document.activeElement, "Escape");
    await settle();
    expect(menu(ctx)).toBeNull();
    expect(ctx.document.activeElement).toBe(more);
    expect(more.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("search", () => {
  it("stays hidden below 15 memories", async () => {
    const ctx = await bootPanel({ items: manyItems(14) });
    expect($(ctx, "memorySearchBox").hidden).toBe(true);
    const ctx2 = await bootPanel({ items: manyItems(15) });
    expect($(ctx2, "memorySearchBox").hidden).toBe(false);
    expect($(ctx2, "memorySearchBox").getAttribute("role")).toBe("search");
  });

  it("filters at once, ignores case and accents, marks the words and says how many", async () => {
    const ctx = await bootPanel({ items: manyItems(18) });
    type($(ctx, "memorySearch"), "MULLER STRASSE");
    const visible = rows(ctx).filter(row => !row.hidden);
    expect(visible.map(row => row.querySelector(".memory-text").textContent)).toEqual(["Prefers Müller’s straße maps"]);
    expect([...visible[0].querySelectorAll("mark")].map(mark => mark.textContent)).toEqual(["Müller", "straße"]);
    expect($(ctx, "memorySearchResult").textContent).toBe("1 memory found.");
    // Groups without a hit step aside; the add rows wait.
    expect(sectionOf(ctx, "role").hidden).toBe(true);
    expect($(ctx, "memorySettingsSection").classList.contains("is-filtering")).toBe(true);
  });

  it("says when nothing matches and clears from there", async () => {
    const ctx = await bootPanel({ items: manyItems(18) });
    type($(ctx, "memorySearch"), "zebra");
    expect($(ctx, "memorySearchEmpty").hidden).toBe(false);
    expect($(ctx, "memorySearchEmptyText").textContent).toBe("No memory matches “zebra”.");
    $(ctx, "memorySearchClear").click();
    expect($(ctx, "memorySearch").value).toBe("");
    expect(rows(ctx).every(row => !row.hidden)).toBe(true);
    expect(ctx.document.activeElement).toBe($(ctx, "memorySearch"));
  });

  it("clears with Escape and goes to the first hit with the down arrow", async () => {
    const ctx = await bootPanel({ items: manyItems(18) });
    const field = $(ctx, "memorySearch");
    type(field, "number 11");
    expectWordSelection(field, ["ArrowDown", "Enter", "Escape"]);
    key(field, "ArrowDown");
    expect(ctx.document.activeElement.classList.contains("memory-row-text")).toBe(true);
    expect(ctx.document.activeElement.textContent).toBe("Memory number 11");
    field.focus();
    const event = key(field, "Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(field.value).toBe("");
  });
});

describe("the empty profile", () => {
  it("says what memory is for, with Agent's switch first, the import second and writing by hand last, in one card", async () => {
    const ctx = await bootPanel({ items: [] });
    const panel = $(ctx, "memorySettingsSection");
    expect(panel.dataset.state).toBe("empty");
    expect($(ctx, "memoryItemsEmpty").hidden).toBe(false);
    const start = panel.querySelector(".memory-start");
    const shown = [...start.children].filter(node => !node.hidden);
    expect(shown[0].id).toBe("memoryItemsEmpty");
    expect(shown[1].querySelector("input").id).toBe("memoryAutoSwitch");
    expect(shown[2].querySelector("button").id).toBe("memoryImportStart");
    expect(shown[3].querySelector("button").id).toBe("memoryWriteStart");
    expect(shown[3].classList.contains("settings-section")).toBe(true);
    expect(shown).toHaveLength(4);
    expect(panel.querySelector(".memory-start-write").hidden).toBe(false);
  });

  it("lets the first memory be written by hand, and goes back when the field closes unused", async () => {
    const ctx = await bootPanel({ items: [] });
    const panel = $(ctx, "memorySettingsSection");
    $(ctx, "memoryWriteStart").click();
    expect(panel.dataset.state).toBe("filled");
    expect(sectionOf(ctx, "role").contains($(ctx, "memoryItemAddForm"))).toBe(true);
    expect(ctx.document.activeElement).toBe($(ctx, "memoryItemInput"));
    key($(ctx, "memoryItemInput"), "Escape");
    await settle();
    expect(panel.dataset.state).toBe("empty");
    expect(ctx.document.activeElement).toBe($(ctx, "memoryWriteStart"));
    $(ctx, "memoryWriteStart").click();
    type($(ctx, "memoryItemInput"), "Nurse in Hamburg");
    key($(ctx, "memoryItemInput"), "Enter");
    await settle();
    expect(textsOf(ctx, "role")).toEqual(["Nurse in Hamburg"]);
    expect(panel.dataset.state).toBe("filled");
    expect(panel.querySelector(".memory-start-write").hidden).toBe(true);
  });

  it("keeps Use my memory in view while memory is paused", async () => {
    const ctx = await bootPanel({ items: [], enabled: false });
    expect($(ctx, "memorySettingsSection").querySelector(".memory-enabled-row").hidden).toBe(false);
  });
});

describe("what is left of the old profile", () => {
  it("shows a field that could not move as a row in its group, saved by PUT, deleted after a question", async () => {
    const ctx = await bootPanel({ items: profileItems(), fields: { style: "Password: hunter2" } });
    const row = () => ctx.document.querySelector("#memoryItemsList [data-key='field:style']");
    expect(row().querySelector(".memory-row-meta").textContent).toContain("From your earlier profile");
    row().querySelector(".memory-row-text").click();
    expect(ctx.window.App.userMemory.isDirty()).toBe(false);
    type(row().querySelector("textarea"), "Tables over prose");
    expect(ctx.window.App.userMemory.isDirty()).toBe(true);
    expect(await ctx.window.App.userMemory.save()).toBe(true);
    expect(ctx.server.last("memory").body).toMatchObject({ style: "Tables over prose", expected_revision: 3 });
    expect(ctx.window.App.userMemory.isDirty()).toBe(false);

    row().querySelector(".memory-row-more").click();
    ctx.document.querySelector(".memory-menu [data-action='delete']").click();
    const dialog = await answerConfirm(ctx, true);
    expect(dialog.querySelector("h2").textContent).toBe("Delete this from your earlier profile?");
    expect(ctx.server.last("memory").body.style).toBe("");
    expect(row() === null || row().classList.contains("is-leaving")).toBe(true);
  });

  it("shows the earlier note read-only, to turn into memories or delete", async () => {
    const ctx = await bootPanel({ items: profileItems(), notes: "I am a nurse.\nShort answers." });
    expect($(ctx, "memoryNoteCard").hidden).toBe(false);
    expect($(ctx, "memoryNoteText").textContent).toBe("I am a nurse.\nShort answers.");
    expect(ctx.document.querySelector("#memoryNoteCard textarea")).toBeNull();
    $(ctx, "memoryNoteDelete").click();
    const dialog = await answerConfirm(ctx, true);
    expect(dialog.querySelector("h2").textContent).toBe("Delete your earlier note?");
    expect(ctx.server.last("memory").body).toMatchObject({ notes: "" });
    expect($(ctx, "memoryNoteCard").hidden).toBe(true);
  });
});

describe("delete all", () => {
  it("asks once, in the app's dialog, and empties the list", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    $(ctx, "clearMemoryItemsBtn").click();
    const dialog = await answerConfirm(ctx, false);
    expect(dialog.querySelector("#appConfirmBody").textContent).toBe("All 5 memories are deleted. This can’t be undone.");
    expect(ctx.server.calls.some(call => call.method === "DELETE")).toBe(false);
    $(ctx, "clearMemoryItemsBtn").click();
    await answerConfirm(ctx, true);
    expect(ctx.server.calls.some(call => call.method === "DELETE")).toBe(true);
    expect($(ctx, "memorySettingsSection").dataset.state).toBe("empty");
  });
});

describe("export", () => {
  it("writes Markdown by group and JSON with every field, in the browser", async () => {
    const ctx = await bootPanel({ items: profileItems(), notes: "Old note." });
    const md = ctx.window.App.userMemory.exportFile("markdown");
    expect(md.name).toMatch(/^consens-memory-\d{4}-\d{2}-\d{2}\.md$/);
    expect(md.type).toContain("text/markdown");
    expect(md.text).toContain("# My memory on consens.io");
    expect(md.text).toContain("## Who you are\n\n- Works night shifts, usually three in a row\n- Nurse on a cardiology ward in Hamburg");
    expect(md.text).toContain("## Not sorted yet\n\n- Has a cat called Miso");
    expect(md.text).toContain("Old note.");
    const json = JSON.parse(ctx.window.App.userMemory.exportFile("json").text);
    expect(json.items).toHaveLength(5);
    expect(json.items[0]).toEqual(expect.objectContaining({ text: expect.any(String), origin: expect.any(String) }));
    expect(json.earlier_note).toBe("Old note.");
  });

  it("downloads a file without asking the server", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    ctx.window.URL.createObjectURL = vi.fn(() => "blob:memory");
    ctx.window.URL.revokeObjectURL = vi.fn();
    const clicks = [];
    ctx.window.HTMLAnchorElement.prototype.click = function () { clicks.push(this.download); };
    const before = ctx.server.calls.length;
    $(ctx, "memoryExportJson").click();
    await settle();
    expect(clicks[0]).toMatch(/\.json$/);
    expect(ctx.server.calls.length).toBe(before);
  });
});

describe("window.App.userMemory", () => {
  it("keeps load, save, isDirty and enableAgentMemory", async () => {
    const ctx = await bootPanel({ items: profileItems() }, { open: false });
    const memory = ctx.window.App.userMemory;
    expect(Object.keys(memory)).toEqual(expect.arrayContaining(["load", "save", "isDirty", "enableAgentMemory"]));
    expect(await memory.load()).toBe(true);
    expect(memory.isDirty()).toBe(false);
    expect(await memory.save()).toBe(false);
    expect(await memory.enableAgentMemory("first_run")).toBe(true);
    expect(ctx.server.last("memory").body).toMatchObject({ auto_memory: true, enabled: true });
    expect($(ctx, "memoryAutoSwitch").checked).toBe(true);
  });

  it("reads the list again on consensio:memory-changed (Remember, Correct, an Agent run)", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    ctx.server.items.push(item("m07", "Remembered from a chat", "focus", { days: 0 }));
    ctx.server.itemsRevision += 1;
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await settle();
    expect(textsOf(ctx, "focus")[0]).toBe("Remembered from a chat");
  });

  it("never applies an older list that answers late", async () => {
    const ctx = await bootPanel({ items: profileItems() });
    const release = ctx.server.holdNext("memory");
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await settle();
    // While that read waits, a delete goes through (a newer revision).
    rowOf(ctx, "m02").querySelector(".memory-row-more").click();
    ctx.document.querySelector(".memory-menu [data-action='delete']").click();
    await settle();
    expect(textsOf(ctx, "role")).not.toContain("Works night shifts, usually three in a row");
    release();
    await settle();
    expect(textsOf(ctx, "role")).not.toContain("Works night shifts, usually three in a row");
  });
});
