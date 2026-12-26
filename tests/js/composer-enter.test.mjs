import { describe, expect, it, vi } from "vitest";
import { bootApp } from "./helpers/appBoot.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

// Enter follows the device, not the window's width, and an Enter that
// confirms an input method's word is never a send.
function boot({ touch = false } = {}) {
  return loadScripts(["static/js/app-core.js"], {
    before(window) {
      window.matchMedia = query => ({ matches: touch && query.includes("pointer: coarse"), addEventListener() {} });
    },
  });
}
const key = (window, init) => new window.KeyboardEvent("keydown", { key: "Enter", ...init });

describe("Enter in the composer", () => {
  it("sends with a keyboard, also in a narrow window, and breaks the line with Shift", () => {
    const { window } = boot();
    window.innerWidth = 600;
    expect(window.App.enterSends(key(window, {}))).toBe(true);
    expect(window.App.enterSends(key(window, { shiftKey: true }))).toBe(false);
    expect(window.App.enterSends(new window.KeyboardEvent("keydown", { key: "a" }))).toBe(false);
  });

  it("is a new paragraph on a touch keyboard, whatever the width", () => {
    const { window } = boot({ touch: true });
    window.innerWidth = 1024;
    expect(window.App.enterSends(key(window, {}))).toBe(false);
  });

  it("belongs to the word an input method is composing, also Safari's keyCode 229", () => {
    const { window } = boot();
    expect(window.App.isComposingKey(key(window, { isComposing: true }))).toBe(true);
    expect(window.App.isComposingKey(key(window, { keyCode: 229 }))).toBe(true);
    expect(window.App.enterSends(key(window, { keyCode: 229 }))).toBe(false);
    expect(window.App.isComposingKey(key(window, {}))).toBe(false);
  });
});

describe.each([{ isComposing: true }, { isComposing: false, keyCode: 229 }])("Japanese input %j", ime => {
  async function composer() {
    const { window, document, errors } = await bootApp({
      body: `
        <aside class="sidebar"><div id="bookmarksContainer"></div></aside>
        <input id="reasoningToggle" type="checkbox">
        <div class="chat-input-container"><textarea id="questionInput"></textarea></div>
        <button id="sendButton" type="button"></button><input id="openrouterKey">`,
      before(window) {
        window.Element.prototype.scrollIntoView = () => {};
        window.auth = { currentUser: { uid: "a", getIdToken: async () => "token" } };
        window.localStorage.setItem("consens.savedPrompts.v1", JSON.stringify({
          uid: "a", prompts: [{ id: "sp_1", name: "契約", text: "契約書を確認してください" }],
        }));
      },
    });
    const field = document.getElementById("questionInput");
    const send = vi.fn();
    window.sendQuestion = send;
    const press = (key, init) => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true, ...init,
    }));
    const type = value => {
      document.activeElement.value = value;
      document.activeElement.dispatchEvent(new window.Event("input", { bubbles: true }));
    };
    field.focus();
    expect(errors).toEqual([]);
    return { window, document, field, send, press, type, errors };
  }

  it("leaves a word in the composer until a separate Enter sends it", async () => {
    const { document, field, send, press, type, errors } = await composer();
    type("日本語");
    document.getElementById("sendButton").disabled = false;
    expect(press("Enter", ime)).toBe(true);
    expect(field.value).toBe("日本語");
    expect(send).not.toHaveBeenCalled();
    expect(press("Enter")).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  it("waits for a separate Ctrl+Enter before interrupting a running answer", async () => {
    const { window, press, type, errors } = await composer();
    type("日本語");
    window.isRunActive = () => true;
    const steer = vi.spyOn(window.App.agentChat, "steer").mockResolvedValue(true);
    expect(press("Enter", { ctrlKey: true, ...ime })).toBe(true);
    expect(steer).not.toHaveBeenCalled();
    expect(press("Enter", { ctrlKey: true })).toBe(false);
    expect(steer).toHaveBeenCalledExactlyOnceWith({ now: true });
    expect(errors).toEqual([]);
  });

  it("keeps the slash match, then inserts the prompt without sending it", async () => {
    const { document, field, send, press, type, errors } = await composer();
    type("/契約");
    const selected = () => document.querySelector('#slashMenu:not([hidden]) [aria-selected=true] .slash-name')?.textContent;
    expect(selected()).toBe("契約");
    const untouched = press("Enter", ime);
    expect(field.value).toBe("/契約");
    expect(untouched).toBe(true);
    for (const key of ["Tab", "ArrowDown", "Escape"]) expect(press(key, ime)).toBe(true);
    expect(selected()).toBe("契約");
    expect(field.value).toBe("/契約");
    expect(press("Enter")).toBe(false);
    expect(field.value).toBe("契約書を確認してください");
    expect(send).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it("keeps shortcuts and the palette out of the word selection", async () => {
    const { document, field, press, type, errors } = await composer();
    expect(press("k", { ctrlKey: true, ...ime })).toBe(true);
    expect(document.getElementById("commandPalette")).toBeNull();
    expect(press("k", { ctrlKey: true })).toBe(false);
    const dialog = document.getElementById("commandPalette");
    type("契約");
    for (const key of ["Enter", "Escape"]) expect(press(key, ime)).toBe(true);
    expect(dialog.open).toBe(true);
    expect(field.value).toBe("");
    expect(press("Enter")).toBe(false);
    expect(dialog.open).toBe(false);
    expect(field.value).toBe("契約書を確認してください");
    expect(errors).toEqual([]);
  });
});
