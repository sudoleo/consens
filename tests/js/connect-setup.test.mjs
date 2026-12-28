import { expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { pressKey } from "./helpers/composition.mjs";

it.each([{ isComposing: true }, { isComposing: false, keyCode: 229 }])(
  "keeps a computer name through word selection (%j) until Enter saves or Escape cancels", async ime => {
    const device = { id: "mac", name: "Laptop", providers: { chatgpt: { state: "ready" } } };
    const request = vi.fn();
    const { window, document } = loadScripts([
      "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/popover.js",
      "static/js/connect-scene.js", "static/js/connect-setup.js",
    ], {
      body: '<dialog><div id="ownPlansSettings"></div></dialog>',
      before(win) {
        win.CSS = { escape: value => value };
        win.App = { connect: {
          PROVIDERS: { chatgpt: { name: "ChatGPT", family: "openai" } }, allowed: () => ["chatgpt"], ofSeveral: named => named,
          user: () => "owner", devices: () => [device], status: () => "ready", handheld: () => false,
          app: () => null, subscribe() {}, load: vi.fn(), request,
        } };
      },
    });
    const dialog = document.querySelector("dialog");
    window.App.modalDialog.open(dialog);
    const rename = () => {
      document.querySelector(".connect-more").click();
      document.querySelector(".connect-menu [role=menuitem]").click();
      const input = document.querySelector(".connect-rename");
      input.value = "仕事用";
      input.focus();
      const handled = pressKey(input, "Enter", ime);
      expect(request).not.toHaveBeenCalled();
      expect(handled).toBe(false);
      expect(pressKey(input, "Escape", ime)).toBe(false);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe("仕事用");
      expect(dialog.open).toBe(true);
      expect(request).not.toHaveBeenCalled();
      return input;
    };
    expect(pressKey(rename(), "Escape")).toBe(true);
    expect(document.querySelector(".connect-device-name").textContent).toBe("Laptop");
    expect(pressKey(rename(), "Enter")).toBe(true);
    expect(request).toHaveBeenCalledExactlyOnceWith("PATCH", "/agent/connect/devices/mac", { name: "仕事用" });
    await vi.waitFor(() => expect(document.querySelector(".connect-more").disabled).toBe(false));
  });
