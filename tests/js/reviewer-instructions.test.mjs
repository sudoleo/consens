/**
 * reviewer-instructions.js -- Settings > Agent > "Instructions for the
 * reviewers": the field keeps itself in the account setting
 * reviewer_instructions, without a Save button.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const KEY = "consensio.reviewerInstructions.v1";
const BODY = `
  <dialog id="systemPromptModal" open>
    <div id="reviewerInstructionsSetting">
      <textarea id="reviewerInstructionsInput" maxlength="1000"></textarea>
      <span id="reviewerInstructionsState" role="status"></span>
      <span id="reviewerInstructionsCount"></span>
    </div>
    <button id="elsewhere" type="button">Elsewhere</button>
  </dialog>
`;

function boot({ stored = null } = {}) {
  const { window, document } = loadScripts(["static/js/user-settings.js", "static/js/reviewer-instructions.js"], {
    body: BODY,
    before(win) {
      win.localStorage.setItem("consensio.settingsReset", "2026-10-12");
      if (stored !== null) win.localStorage.setItem(KEY, stored);
    },
  });
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const field = document.getElementById("reviewerInstructionsInput");
  const type = text => {
    field.value = text;
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  return { window, document, field, type, settings: window.App.userSettings,
    state: document.getElementById("reviewerInstructionsState"),
    count: document.getElementById("reviewerInstructionsCount") };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the field for the reviewers' instructions", () => {
  it("shows what the account holds", () => {
    const { field, state } = boot({ stored: "Check every figure." });
    expect(field.value).toBe("Check every figure.");
    expect(state.textContent).toBe("");
  });

  it("keeps the words once the typing rests, and says so for a moment", () => {
    const { type, settings, state } = boot();
    type("Check every");
    vi.advanceTimersByTime(500);
    type("Check every figure. ");
    vi.advanceTimersByTime(500);
    // Still typing: nothing is saved between two keystrokes.
    expect(settings.get("reviewer_instructions")).toBeUndefined();
    vi.advanceTimersByTime(500);
    expect(settings.get("reviewer_instructions")).toBe("Check every figure.");
    expect(state.textContent).toBe("Saved");
    expect(state.dataset.tone).toBe("ok");
    vi.advanceTimersByTime(3000);
    expect(state.textContent).toBe("");
  });

  it("keeps them at once when the field is left", () => {
    const { window, field, type, settings } = boot();
    type("Mark advice that only holds in the US.");
    field.dispatchEvent(new window.Event("blur"));
    expect(settings.get("reviewer_instructions")).toBe("Mark advice that only holds in the US.");
  });

  it("keeps them when Settings closes before the typing rested", () => {
    const { window, document, type, settings } = boot();
    type("Check the dates.");
    document.getElementById("systemPromptModal").dispatchEvent(new window.Event("close"));
    expect(settings.get("reviewer_instructions")).toBe("Check the dates.");
  });

  it("removes them when the field is emptied", () => {
    const { window, field, type, settings, state } = boot({ stored: "Check every figure." });
    type("   ");
    field.dispatchEvent(new window.Event("blur"));
    expect(settings.get("reviewer_instructions")).toBeUndefined();
    expect(state.textContent).toBe("Removed");
  });

  it("says nothing when the field is left as it was", () => {
    const { window, field, type, state } = boot({ stored: "Check every figure." });
    const changes = [];
    window.addEventListener("consensio:settings-change", event => changes.push(event.detail));
    type("Check every figure. ");
    field.dispatchEvent(new window.Event("blur"));
    expect(changes).toEqual([]);
    expect(state.textContent).toBe("");
  });

  it("keeps words it cannot save in the field and says why", () => {
    const { window, field, type, settings, state } = boot({ stored: "Check every figure." });
    type("half an emoji \ud83d");
    field.dispatchEvent(new window.Event("blur"));
    expect(settings.get("reviewer_instructions")).toBe("Check every figure.");
    expect(field.value).toBe("half an emoji \ud83d");
    expect(state.dataset.tone).toBe("error");
    expect(state.textContent).toContain("can’t be saved");
  });

  it("counts only near the limit", () => {
    const { type, count } = boot();
    type("x".repeat(899));
    expect(count.textContent).toBe("");
    type("x".repeat(900));
    expect(count.textContent).toBe("900 / 1000");
    type("x".repeat(1000));
    expect(count.dataset.full).toBe("true");
  });

  it("follows the account from another tab, but never over an edit of its own", () => {
    const { window, field, type, settings } = boot({ stored: "Old words." });
    const arrive = text => {
      window.localStorage.setItem(KEY, text);
      window.dispatchEvent(new window.CustomEvent("consensio:settings-change",
        { detail: { names: ["reviewer_instructions"], source: "tab", previous: { reviewer_instructions: "Old words." } } }));
    };
    arrive("New words.");
    expect(field.value).toBe("New words.");
    type("My own edit");
    window.localStorage.setItem(KEY, "Newer words.");
    window.dispatchEvent(new window.CustomEvent("consensio:settings-change",
      { detail: { names: ["reviewer_instructions"], source: "tab", previous: { reviewer_instructions: "New words." } } }));
    expect(field.value).toBe("My own edit");
    expect(settings.get("reviewer_instructions")).toBe("Newer words.");
  });

  it("drops an unsaved edit when the account signs out", () => {
    const { window, field, type, settings } = boot({ stored: "Account A's words." });
    type("Account A's unsaved edit");
    window.localStorage.removeItem(KEY);
    window.dispatchEvent(new window.CustomEvent("consensio:settings-change",
      { detail: { names: ["reviewer_instructions"], source: "signout", previous: { reviewer_instructions: "Account A's words." } } }));
    expect(field.value).toBe("");
    vi.advanceTimersByTime(2000);
    expect(settings.get("reviewer_instructions")).toBeUndefined();
  });
});
