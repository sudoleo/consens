import { describe, expect, it, vi } from "vitest";
import { APP_SCRIPTS, templateSlice } from "./helpers/appBoot.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

const settings = templateSlice('id="systemPromptModal"', "</dialog>");
const setting = "static/js/paste-setting.js";
const files = APP_SCRIPTS.filter(file => file === "static/js/composer-paste.js" || file === setting);
const key = "consensio.warnOnPaste";

function boot({ body = settings, enabled = false, nativeChat = null, scripts = files } = {}) {
  const errors = [];
  const page = loadScripts(scripts, {
    body,
    before(window) {
      window.addEventListener("error", event => errors.push(event.error || event.message));
      window.App = { nativeChat, composerDrafts: { secretAsked: () => false } };
      if (enabled) window.localStorage.setItem(key, "1");
    },
  });
  expect(errors).toEqual([]);
  return page;
}

describe("paste warning in Agent settings", () => {
  it("binds the browser preference to the head guard in app load order", () => {
    const { document, window } = boot();
    const toggle = document.querySelector("#agentSettingsSection #warnOnPaste");
    expect(toggle.checked).toBe(false);
    expect(window.localStorage.getItem(key)).toBeNull();
    toggle.click();
    expect(window.App.pasteGuard.enabled()).toBe(true);
    window.localStorage.setItem(key, "0");
    window.dispatchEvent(new window.StorageEvent("storage", { key }));
    expect(toggle.checked).toBe(false);
    window.localStorage.setItem(key, "1");
    window.dispatchEvent(new window.Event("pageshow"));
    expect(toggle.checked).toBe(true);
    toggle.click();
    expect(window.App.pasteGuard.enabled()).toBe(false);
  });

  it.each([
    ["in the native editor", { nativeChat: {} }],
    ["without the head guard", { scripts: [setting] }],
  ])("omits the switch %s", (_, options) => {
    const { document } = boot(options);
    expect(document.getElementById("warnOnPaste")).toBeNull();
  });

  it.each(["", '<input id="suggestNextSwitch">'])("holds a paste before any editor handler without a settings row (%s)", extra => {
    const { document, window } = boot({ body: '<textarea id="questionInput"></textarea>' + extra, enabled: true });
    expect(document.getElementById("warnOnPaste")).toBeNull();
    const input = document.getElementById("questionInput");
    const receive = vi.fn();
    input.addEventListener("paste", receive);
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    event.clipboardData = { getData: () => "sk-" + "synthetic".repeat(4) };
    input.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(receive).not.toHaveBeenCalled();
  });
});
