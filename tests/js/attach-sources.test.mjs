import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// The tiles of the (+) menu: each is only there where it opens what it names.
const BODY = `<div class="chat-input-container"><div id="attachmentBar" data-max-files="5" hidden></div>
  <textarea id="questionInput"></textarea><button id="attachTrigger"></button>
  <div id="attachMenu" hidden>
    <button id="attachCameraOption" hidden></button><button id="attachPhotosOption" hidden></button>
    <button id="attachUploadOption"></button>
  </div>
  <input id="attachFileInput" type="file" accept=".pdf,.png,image/png" multiple>
  <input id="attachPhotoInput" type="file" accept="image/png" multiple>
  <input id="attachCameraInput" type="file" accept="image/png">
</div>`;

const MB = 1024 * 1024;

function boot({ capture = false, app = null } = {}) {
  const ctx = loadScripts(["static/js/native-bridge.js", "static/js/attachments.js"], {
    body: BODY,
    before(window) {
      window.auth = { currentUser: { uid: "u1" } };
      window.App = { trackAppEvent: vi.fn(), toast: vi.fn() };
      if (capture) Object.defineProperty(window.HTMLInputElement.prototype, "capture", { value: "", configurable: true });
      if (app) {
        window.consensNative = { version: 1, capabilities: app.capabilities };
        window.webkit = { messageHandlers: { consens: { postMessage: app.postMessage } } };
      }
    },
  });
  const { document } = ctx;
  const clicked = [];
  for (const id of ["attachFileInput", "attachPhotoInput", "attachCameraInput"]) {
    document.getElementById(id).click = () => clicked.push(id);
  }
  const visible = () => ["attachCameraOption", "attachPhotosOption", "attachUploadOption"]
    .filter(id => !document.getElementById(id).hidden);
  return { ...ctx, clicked, visible };
}

const settle = window => new Promise(resolve => window.setTimeout(resolve, 0));

describe("ways to attach", () => {
  it("offers Files alone where the browser cannot open a camera or a photo picker", () => {
    const { document, visible, clicked } = boot();
    expect(visible()).toEqual(["attachUploadOption"]);
    expect(document.getElementById("attachFileInput").accept).toBe(".pdf,.png,image/png");
    document.getElementById("attachUploadOption").click();
    expect(clicked).toEqual(["attachFileInput"]);
  });

  it("opens the camera, the photos and the files of a phone's browser each from its own tile", () => {
    const { document, visible, clicked } = boot({ capture: true });
    expect(visible()).toEqual(["attachCameraOption", "attachPhotosOption", "attachUploadOption"]);
    // Beside Photos, Files asks for documents, so iOS opens its file browser at once.
    expect(document.getElementById("attachFileInput").accept).not.toMatch(/image|png/);
    document.getElementById("attachCameraOption").click();
    document.getElementById("attachPhotosOption").click();
    document.getElementById("attachUploadOption").click();
    expect(clicked).toEqual(["attachCameraInput", "attachPhotoInput", "attachFileInput"]);
  });

  it("asks the app for the picker a tile names and adds what comes back", async () => {
    const postMessage = vi.fn(async () => ({
      ok: true, files: [{ name: "notes.txt", mime: "text/plain", size: 10, data: "SGFsbG8gV2VsdA==" }],
    }));
    const { window, document, visible, clicked } = boot({ capture: true, app: { capabilities: ["pick-files"], postMessage } });
    expect(visible()).toEqual(["attachCameraOption", "attachPhotosOption", "attachUploadOption"]);
    document.getElementById("attachPhotosOption").click();
    await settle(window);
    await settle(window);
    expect(clicked).toEqual([]);
    expect(postMessage).toHaveBeenCalledWith({
      v: 1, type: "pick-files", payload: { source: "photos", count: 5, maxBytes: 15 * MB },
    });
    expect(window.pendingAttachments.map(att => [att.name, att.mime])).toEqual([["notes.txt", "text/plain"]]);
  });

  it("names a file the app picked that is too large, and a camera the device does not have", async () => {
    const postMessage = vi.fn(async ({ payload }) => (payload.source === "camera"
      ? { ok: false, error: "unsupported" }
      : { ok: true, files: [{ name: "Scan.pdf", mime: "application/pdf", size: 20 * MB }] }));
    const { window, document } = boot({ app: { capabilities: ["pick-files"], postMessage } });
    document.getElementById("attachUploadOption").click();
    await settle(window);
    expect(window.App.toast).toHaveBeenLastCalledWith({ message: expect.stringContaining("'Scan.pdf' is 20"), tone: "error" });
    document.getElementById("attachCameraOption").click();
    await settle(window);
    expect(window.App.toast).toHaveBeenLastCalledWith({ message: "This device has no camera.", tone: "error" });
    expect(window.pendingAttachments).toEqual([]);
  });

  it("keeps to Files and its input in an app that cannot pick by name", () => {
    const { visible, clicked, document } = boot({ capture: true, app: { capabilities: ["save-file"], postMessage: vi.fn() } });
    expect(visible()).toEqual(["attachUploadOption"]);
    expect(document.getElementById("attachFileInput").accept).toBe(".pdf,.png,image/png");
    document.getElementById("attachUploadOption").click();
    expect(clicked).toEqual(["attachFileInput"]);
  });

  it("asks a guest to log in instead of opening anything", () => {
    const { window, document, clicked } = boot({ capture: true });
    window.auth.currentUser = null;
    window.App.askToLogIn = vi.fn();
    document.getElementById("attachCameraOption").click();
    expect(clicked).toEqual([]);
    expect(window.App.askToLogIn).toHaveBeenCalledWith("Log in to add files.", expect.objectContaining({ source: "attachments" }));
  });
});
