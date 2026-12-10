import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// The same fixtures the Swift tests decode (ios/ConsensKit): what the page
// posts here is what the app reads there.
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..",
  "ios", "ConsensKit", "Tests", "ConsensKitTests", "Fixtures", "bridge");
const fixture = name => JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"));
const replies = fixture("replies");

function inApp(reply = replies.done, manifest = fixture("manifest")) {
  const postMessage = vi.fn(async () => structuredClone(reply));
  const setup = loadScripts(["static/js/native-bridge.js"], {
    before: window => {
      window.consensNative = manifest;
      window.webkit = { messageHandlers: { consens: { postMessage } } };
    },
  });
  return { ...setup, postMessage };
}

describe("native bridge", () => {
  it("is absent in a browser", () => {
    const { window } = loadScripts(["static/js/native-bridge.js"]);
    expect(window.App.native).toBeNull();
  });

  it("knows the capabilities the app announced, and no others", () => {
    const manifest = fixture("manifest");
    const { window } = inApp();
    expect(window.App.native.version).toBe(manifest.version);
    for (const name of manifest.capabilities) expect(window.App.native.can(name)).toBe(true);
    expect(window.App.native.can("no-such-capability")).toBe(false);
  });

  it("stays away from an app that speaks another version", () => {
    const { window } = inApp(replies.done, { ...fixture("manifest"), version: 2 });
    expect(window.App.native).toBeNull();
  });

  it("posts a file as the app expects it", async () => {
    const { call, request } = fixture("save-file");
    const { window, postMessage } = inApp(replies.completed);
    const blob = new window.Blob([call.text], { type: `${call.mime};charset=utf-8` });
    await expect(window.App.native.saveFile(blob, call.name)).resolves.toBe(true);
    expect(postMessage).toHaveBeenCalledWith(request);
  });

  it("tells a closed share sheet from a saved file", async () => {
    const { call } = fixture("save-file");
    const { window } = inApp(replies.dismissed);
    const blob = new window.Blob([call.text], { type: call.mime });
    await expect(window.App.native.saveFile(blob, call.name)).resolves.toBe(false);
  });

  it("posts a link and the theme as the app expects them", async () => {
    const link = fixture("open-external");
    const theme = fixture("appearance");
    const { window, postMessage } = inApp();
    await window.App.native.openExternal(link.call.url);
    await window.App.native.setAppearance(theme.call.scheme);
    expect(postMessage.mock.calls.map(([message]) => message)).toEqual([link.request, theme.request]);
  });

  it("asks the app for Google's ID token", async () => {
    const { request } = fixture("sign-in-google");
    const { window, postMessage } = inApp(replies.signedIn);
    await expect(window.App.native.signInWithGoogle()).resolves.toBe(replies.signedIn.idToken);
    expect(postMessage).toHaveBeenCalledWith(request);
  });

  it("says when the person closed Google's page", async () => {
    const { window } = inApp(replies.cancelled);
    await expect(window.App.native.signInWithGoogle()).rejects.toMatchObject({ code: "cancelled" });
  });

  it("turns a refusal into an error with the app's reason", async () => {
    const { window } = inApp(replies.refused);
    const failure = window.App.native.openExternal("https://example.org/");
    await expect(failure).rejects.toMatchObject({ code: replies.refused.error, message: "The link couldn’t be opened. Try again." });
  });
});

describe("App.saveFile", () => {
  it("downloads in a browser", async () => {
    const { window } = loadScripts(["static/js/native-bridge.js"]);
    window.URL.createObjectURL = vi.fn(() => "blob:https://consens.io/1");
    window.URL.revokeObjectURL = vi.fn();
    const clicked = [];
    window.HTMLAnchorElement.prototype.click = function () { clicked.push([this.href, this.download, this.isConnected]); };
    await window.App.saveFile(new window.Blob(["x"]), "notes.md");
    expect(clicked).toEqual([["blob:https://consens.io/1", "notes.md", true]]);
    expect(window.document.querySelector("a")).toBeNull();
  });

  it("hands the file to the app, and says so when the app could not save it", async () => {
    const { window, postMessage } = inApp(replies.refused);
    window.App.toast = vi.fn();
    window.URL.createObjectURL = vi.fn();
    await expect(window.App.saveFile(new window.Blob(["x"], { type: "text/plain" }), "a.txt")).resolves.toBeUndefined();
    expect(postMessage).toHaveBeenCalledOnce();
    expect(window.URL.createObjectURL).not.toHaveBeenCalled();
    expect(window.App.toast).toHaveBeenCalledWith({ message: "The file couldn’t be saved. Try again.", tone: "error" });
  });
});
