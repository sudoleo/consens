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
  it("does without glass while the phone reduces transparency or raises contrast", () => {
    const { event, reduced, contrast, usual } = fixture("transparency");
    const { window, document } = inApp();
    const say = detail => window.dispatchEvent(new window.CustomEvent(event, { detail }));
    const marks = () => ["no-glass", "more-contrast"].filter(name => document.documentElement.classList.contains(name));
    say(reduced);
    expect(marks()).toEqual(["no-glass"]);
    say(contrast);
    expect(marks()).toEqual(["no-glass", "more-contrast"]);
    say(usual);
    expect(marks()).toEqual([]);
  });

  it("follows the iPhone's text size up to the largest standard one", () => {
    const followed = [];
    let size = 17;
    const { document } = loadScripts(["static/js/native-bridge.js"], {
      before: window => {
        window.consensNative = fixture("manifest");
        window.webkit = { messageHandlers: { consens: { postMessage: vi.fn(async () => replies.done) } } };
        window.CSS = { supports: (name, value) => name === "font" && value === "-apple-system-body" };
        window.ResizeObserver = class { constructor(fn) { followed.push(fn); } observe() {} };
        const read = window.getComputedStyle.bind(window);
        window.getComputedStyle = node => node.style.font === "-apple-system-body" || node.getAttribute("aria-hidden") === "true"
          ? { fontSize: size + "px" } : read(node);
      },
    });
    const scale = () => document.documentElement.style.getPropertyValue("-webkit-text-size-adjust");
    expect(scale()).toBe("");
    const seen = [21, 53, 14, 17].map(next => { size = next; followed.forEach(fn => fn()); return scale(); });
    expect(seen).toEqual(["124%", "135%", "88%", ""]);
  });

  it("is absent in a browser", () => {
    const { window } = loadScripts(["static/js/native-bridge.js"]);
    expect(window.App.native).toBeNull();
  });

  it("marks the page as inside the app only where the bridge speaks", () => {
    const marked = setup => setup.document.documentElement.classList.contains("native-app");
    expect(marked(loadScripts(["static/js/native-bridge.js"]))).toBe(false);
    expect(marked(inApp())).toBe(true);
    // An app this page does not understand gets the browser's page, legal line included.
    expect(marked(inApp(replies.done, { ...fixture("manifest"), version: 2 }))).toBe(false);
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

  it("reserves the iPhone's own tab height and sends only the screen state", async () => {
    const { request } = fixture("navigation");
    const { document, window, postMessage } = inApp();
    expect(document.documentElement.classList.contains("native-tabs")).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--native-tab-height")).toBe(fixture("manifest").tabBarHeight + "px");
    await window.App.native.setNavigation({ ...request.payload, draft: "private" });
    expect(postMessage).toHaveBeenCalledWith(request);
  });

  it("keeps the web controls without a usable native tab bar", () => {
    const manifest = fixture("manifest");
    for (const old of [{ ...manifest, capabilities: ["ready"] }, { ...manifest, tabBarHeight: "60" }]) {
      const { document } = inApp(replies.done, old);
      expect(document.documentElement.classList.contains("native-tabs")).toBe(false);
    }
  });

  it("only replaces the composer after an explicit acknowledgement of the shared request", async () => {
    const { request } = fixture("chat-controls");
    const { window, postMessage } = inApp(replies.completed);
    await expect(window.App.native.setChatControls(request.payload)).resolves.toBe(true);
    expect(postMessage).toHaveBeenCalledWith(request);
    await expect(inApp().window.App.native.setChatControls(request.payload)).resolves.toBe(false);
    await expect(inApp(replies.refused).window.App.native.setChatControls(request.payload)).rejects.toMatchObject({ code: "too-large" });
  });

  it("only sends chat destinations and stops and requires explicit acceptance", async () => {
    const { window, postMessage } = inApp(replies.completed);
    const messages = fixture("chat-scroll");
    for (const { payload: { channel, action, top } } of messages) {
      await expect(window.App.native.scrollChat(channel, action, top)).resolves.toBe(true);
    }
    const requests = postMessage.mock.calls.map(([message]) => message).filter(message => message.type !== "ready");
    expect(requests).toEqual(messages);
    await expect(inApp().window.App.native.scrollChat("editor-a", "send", 5400)).resolves.toBe(false);
    postMessage.mockImplementationOnce(() => { throw new Error("unavailable"); });
    await expect(window.App.native.scrollChat("editor-a", "follow", 5500)).rejects.toThrow("unavailable");
  });

  it("never hands the app half an emoji, which would refuse the whole field", async () => {
    const { request } = fixture("chat-controls");
    const { window, postMessage } = inApp(replies.completed);
    const title = "Packliste 🎒".slice(0, 11);
    await window.App.native.setChatControls({ ...request.payload, title });
    await window.App.share({ text: "ganz 🎒", title });
    const sent = type => postMessage.mock.calls.map(([message]) => message).find(message => message.type === type).payload;
    expect(sent("chat-controls")).toEqual({ ...request.payload, title: "Packliste \ufffd" });
    expect(sent("share")).toEqual({ text: "ganz 🎒", title: "Packliste \ufffd" });
  });

  it("requires a positive native reply for the account's launch request", async () => {
    const { request } = fixture("launch-dictation");
    const { window, postMessage } = inApp(replies.completed);
    await expect(window.App.native.launchDictation("begin", "example")).resolves.toBe(true);
    expect(postMessage).toHaveBeenCalledWith(request);
    await expect(inApp().window.App.native.launchDictation("begin", "example")).resolves.toBe(false);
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
    const asked = postMessage.mock.calls.map(([message]) => message).filter(message => message.type !== "ready");
    expect(asked).toEqual([link.request, theme.request]);
  });

  it("asks the app for Google's ID token", async () => {
    const { request } = fixture("sign-in-google");
    const { window, postMessage } = inApp(replies.signedIn);
    await expect(window.App.native.signInWithGoogle()).resolves.toBe(replies.signedIn.idToken);
    expect(postMessage).toHaveBeenCalledWith(request);
  });

  it("asks the app for what Apple's sheet gives", async () => {
    const { ok, ...given } = replies.signedInApple;
    const { window, postMessage } = inApp(replies.signedInApple);
    await expect(window.App.native.signInWithApple()).resolves.toEqual(given);
    expect(postMessage).toHaveBeenCalledWith(fixture("sign-in-apple").request);
    await expect(inApp(replies.cancelled).window.App.native.signInWithApple()).rejects.toMatchObject({ code: "cancelled" });
  });

  it("says when the person closed Google's page", async () => {
    const { window } = inApp(replies.cancelled);
    await expect(window.App.native.signInWithGoogle()).rejects.toMatchObject({ code: "cancelled" });
  });

  it("opens a service's sign-in page and hands back where it ended", async () => {
    const { call, request } = fixture("web-sign-in");
    const { window, postMessage } = inApp(replies.returned);
    await expect(window.App.native.webSignIn(call.url)).resolves.toBe(replies.returned.callback);
    expect(postMessage).toHaveBeenCalledWith(request);
    await expect(inApp(replies.cancelled).window.App.native.webSignIn(call.url))
      .rejects.toMatchObject({ code: "cancelled" });
  });

  it("posts a haptic, something to share and the page's word that it stands as the app expects them", async () => {
    const haptic = fixture("haptics");
    const shared = fixture("share");
    const ready = fixture("ready");
    const { window, postMessage } = inApp(replies.completed);
    await new Promise(resolve => window.setTimeout(resolve, 0));
    postMessage.mockClear();
    await window.App.native.haptic(haptic.call.kind);
    await expect(window.App.native.share(shared.call)).resolves.toBe(true);
    await window.App.native.ready();
    await window.App.native.find();
    expect(postMessage.mock.calls.map(([message]) => message))
      .toEqual([haptic.request, shared.request, ready.request, fixture("find").request]);
  });

  it("says it stands once the page has run and painted, once", async () => {
    const { request } = fixture("ready");
    const { window, postMessage } = inApp();
    await new Promise(resolve => window.setTimeout(resolve, 0));
    expect(postMessage.mock.calls.filter(([message]) => message.type === "ready")).toEqual([[request]]);
  });

  it("keeps the cover until the page has painted without its own controls", async () => {
    const frames = [];
    const postMessage = vi.fn(async () => structuredClone(replies.done));
    const { window } = loadScripts(["static/js/native-bridge.js"], {
      before: window => {
        window.consensNative = fixture("manifest");
        window.webkit = { messageHandlers: { consens: { postMessage } } };
        window.requestAnimationFrame = callback => frames.push(callback);
      },
    });
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    const paint = async () => { frames.splice(0).forEach(callback => callback()); await settle(); };
    const stands = () => postMessage.mock.calls.some(([message]) => message.type === "ready");
    let acknowledge;
    window.App.nativeChat = { ready: new Promise(resolve => { acknowledge = resolve; }) };
    await settle();
    await paint();
    await paint();
    acknowledge();
    await settle();
    expect(stands()).toBe(false);
    await paint();
    expect(stands()).toBe(false);
    await paint();
    expect(stands()).toBe(true);
  });

  it("does not say it stands to an app that does not wait for it", async () => {
    const manifest = fixture("manifest");
    const { window, postMessage } = inApp(replies.done, {
      ...manifest, capabilities: manifest.capabilities.filter(name => name !== "ready"),
    });
    await new Promise(resolve => window.setTimeout(resolve, 0));
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("asks the app for one picker and hands its files on as the page reads them", async () => {
    const { call, request } = fixture("pick-files");
    const { window, postMessage } = inApp(replies.picked);
    const files = await window.App.native.pickFiles(call);
    expect(postMessage).toHaveBeenCalledWith(request);
    expect(files[0]).toBeInstanceOf(window.File);
    expect([files[0].name, files[0].type, files[0].size]).toEqual(["notes.txt", "text/plain", 10]);
    const reader = new window.FileReader();
    const read = new Promise(resolve => reader.addEventListener("load", () => resolve(reader.result)));
    reader.readAsText(files[0]);
    await expect(read).resolves.toBe("Hallo Welt");
    expect(window.App.native.pickedData(files[0])).toBe(window.btoa("Hallo Welt"));
    expect(window.App.native.pickedData(files[0].slice(0))).toBeUndefined();
    expect(window.App.native.pickedData(files[1])).toBeUndefined();
    // Too large for the page: no bytes, enough to say so.
    expect(files[1]).toEqual({ name: "IMG_0001.jpeg", type: "image/jpeg", size: 20971520 });
  });

  it("says what was picked before the app has read it, for this picker alone", async () => {
    const { call, picked } = fixture("pick-files");
    const { window, postMessage } = inApp(replies.picked);
    const reply = Promise.withResolvers(), onPicked = vi.fn();
    postMessage.mockImplementation(() => reply.promise);
    const files = window.App.native.pickFiles({ ...call, onPicked });
    window.dispatchEvent(new window.CustomEvent(picked.event, { detail: { files: picked.files } }));
    expect(onPicked.mock.calls).toEqual([[picked.files.map(({ name, mime }) => ({ name, type: mime }))]]);
    reply.resolve({ ok: true, files: [] });
    await files;
    window.dispatchEvent(new window.CustomEvent(picked.event, { detail: { files: picked.files } }));
    expect(onPicked).toHaveBeenCalledTimes(1);
  });

  it("hears a closed picker as no files and a missing camera as the app's reason", async () => {
    const { call } = fixture("pick-files");
    const closed = inApp(replies.done);
    await expect(closed.window.App.native.pickFiles(call)).resolves.toEqual([]);
    const { window } = inApp({ ok: false, error: "unsupported" });
    await expect(window.App.native.pickFiles({ ...call, source: "camera" })).rejects.toMatchObject({ code: "unsupported" });
  });

  it("takes what was shared as the app expects it", async () => {
    const calls = fixture("shared-items");
    const { window, postMessage } = inApp(replies.drop);
    await new Promise(resolve => window.setTimeout(resolve, 0));
    postMessage.mockClear();
    for (const { call, id } of calls) await window.App.native.sharedItems(call, id);
    expect(postMessage.mock.calls.map(([message]) => message)).toEqual(calls.map(({ request }) => request));
    const { id, text, files } = replies.drop;
    await expect(window.App.native.sharedItems("take")).resolves.toEqual({ id, text, files });
    await expect(inApp(replies.done).window.App.native.sharedItems("take")).resolves.toEqual({ files: [] });
  });

  it("asks about notifications as the app expects it and hands back what it says", async () => {
    const calls = fixture("push");
    const { window, postMessage } = inApp(replies.pushAddress);
    await new Promise(resolve => window.setTimeout(resolve, 0));
    postMessage.mockClear();
    for (const { call } of calls) await window.App.native.push(call);
    expect(postMessage.mock.calls.map(([message]) => message)).toEqual(calls.map(({ request }) => request));
    await expect(window.App.native.push("register")).resolves.toEqual(replies.pushAddress);
    await expect(inApp(replies.failed).window.App.native.push("register")).rejects.toMatchObject({ code: "failed" });
  });

  it("starts and ends a running answer on the Lock Screen as the app expects it", async () => {
    const calls = fixture("live-activity");
    const { window, postMessage } = inApp(replies.pushAddress);
    await new Promise(resolve => window.setTimeout(resolve, 0));
    postMessage.mockClear();
    for (const { args } of calls) await window.App.native.liveActivity(...args);
    expect(postMessage.mock.calls.map(([message]) => message)).toEqual(calls.map(({ request }) => request));
  });

  it("asks for the one display of all runs as the app expects it", async () => {
    const calls = fixture("live-runs");
    const { window, postMessage } = inApp(replies.pushAddress);
    await new Promise(resolve => window.setTimeout(resolve, 0));
    postMessage.mockClear();
    for (const { args } of calls) await window.App.native.liveRuns(...args);
    expect(postMessage.mock.calls.map(([message]) => message)).toEqual(calls.map(({ request }) => request));
    await expect(inApp(replies.displayAddress).window.App.native.liveRuns("start", "c", 1)).resolves.toEqual(replies.displayAddress);
  });

  it("asks for the widget's access as the app expects it and hands back the app's reply", async () => {
    const { calls, tokenId } = fixture("widget-access");
    const { window, postMessage } = inApp(replies.connected);
    await new Promise(resolve => window.setTimeout(resolve, 0));
    postMessage.mockClear();
    for (const { call } of calls) {
      await expect(window.App.native.widgetAccess({ ...call, label: "iPhone" })).resolves.toEqual(replies.connected);
    }
    expect(postMessage.mock.calls.map(([message]) => message)).toEqual(calls.map(({ request }) => request));
    expect(replies.connected.tokenId).toBe(tokenId);
    const off = inApp(replies.disconnected);
    await expect(off.window.App.native.widgetAccess({ action: "status" })).resolves.toEqual({ ok: true, connected: false });
  });

  it("says why the app could not connect the widget", async () => {
    const { calls } = fixture("widget-access");
    const { window } = inApp(replies.failed);
    await expect(window.App.native.widgetAccess(calls[1].call)).rejects.toMatchObject({ code: "failed" });
    const invalid = inApp({ ok: false, error: "invalid" });
    await expect(invalid.window.App.native.widgetAccess({ action: "connect", token: "x" })).rejects.toMatchObject({ code: "invalid" });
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
    expect(postMessage.mock.calls.filter(([message]) => message.type === "save-file")).toHaveLength(1);
    expect(window.URL.createObjectURL).not.toHaveBeenCalled();
    expect(window.App.toast).toHaveBeenCalledWith({ message: "The file couldn’t be saved. Try again.", tone: "error" });
  });
});

describe("App.haptic", () => {
  it("is there for every module and makes nothing vibrate, in the app and in a browser", async () => {
    const browser = loadScripts(["static/js/native-bridge.js"]).window;
    browser.navigator.vibrate = vi.fn();
    expect(browser.App.haptic("success")).toBeUndefined();
    expect(browser.navigator.vibrate).not.toHaveBeenCalled();
    const { window, postMessage } = inApp();
    await new Promise(resolve => window.setTimeout(resolve, 0));
    postMessage.mockClear();
    window.App.haptic("selection");
    expect(postMessage).not.toHaveBeenCalled();
  });
});

describe("App.share", () => {
  it("opens the app's share sheet and says whether the person shared", async () => {
    const { call, request } = fixture("share");
    const shared = inApp(replies.completed);
    await expect(shared.window.App.share(call)).resolves.toBe(true);
    expect(shared.postMessage).toHaveBeenCalledWith(request);
    const closed = inApp(replies.dismissed);
    await expect(closed.window.App.share(call)).resolves.toBe(false);
    const refused = inApp(replies.refused);
    await expect(refused.window.App.share(call)).resolves.toBe(false);
  });

  it("makes a relative link whole and refuses what is no link", async () => {
    const { window, postMessage } = inApp(replies.completed);
    await new Promise(resolve => window.setTimeout(resolve, 0));
    postMessage.mockClear();
    await window.App.share({ url: "/s/abc" });
    expect(postMessage).toHaveBeenCalledWith({ v: 1, type: "share", payload: { url: "https://consens.io/s/abc" } });
    await expect(window.App.share({ title: "only a title" })).resolves.toBe(false);
    await expect(window.App.share({ url: "http://[" })).resolves.toBe(false);
    expect(postMessage).toHaveBeenCalledOnce();
  });

  it("uses the browser's share sheet where there is one, and says false where there is none", async () => {
    const { window } = loadScripts(["static/js/native-bridge.js"]);
    await expect(window.App.share({ text: "a" })).resolves.toBe(false);
    window.navigator.share = vi.fn(async () => {});
    await expect(window.App.share({ title: "t", url: "https://consens.io/s/x" })).resolves.toBe(true);
    expect(window.navigator.share).toHaveBeenCalledWith({ title: "t", url: "https://consens.io/s/x" });
    window.navigator.share = vi.fn(async () => { throw new window.DOMException("closed", "AbortError"); });
    await expect(window.App.share({ text: "a" })).resolves.toBe(false);
  });
});
