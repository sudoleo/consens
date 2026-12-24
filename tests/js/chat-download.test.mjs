/**
 * A chat as a Markdown file (static/js/chat-download.js): the file's name,
 * and that the row comes back whatever happened.
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

function boot({ status = 200, title = "Rom: 3 Tage / Mai?" } = {}) {
  const file = { type: "text/markdown" };
  const { window, document } = loadScripts(["static/js/chat-download.js"], {
    body: '<div id="bookmarksContainer"><div class="bookmark" data-id="a"><p>Rom</p></div></div>',
    before(win) {
      win.bookmarksData = [{ id: "a", title, query: "Which train?" }];
      win.auth = { currentUser: { uid: "u", getIdToken: async () => "token" } };
      win.App = { saveFile: vi.fn(async () => {}), showPopup: vi.fn(), authState: { generation: 1 } };
      win.fetch = vi.fn(async () => ({ ok: status === 200, status, blob: async () => file }));
    },
  });
  return { window, app: window.App, file, row: document.querySelector(".bookmark") };
}

describe("downloading a chat", () => {
  it("saves the server's document under the chat's name", async () => {
    const { window, app, file, row } = boot();
    const done = app.chatDownload.save("a");
    expect(row.classList.contains("is-loading")).toBe(true);
    // A second press while it loads asks for nothing more.
    app.chatDownload.save("a");
    await done;
    expect(window.fetch).toHaveBeenCalledTimes(1);
    expect(window.fetch.mock.calls[0][0]).toMatch(/^\/bookmarks\/a\/markdown\?zone=\w+/);
    expect(app.saveFile).toHaveBeenCalledWith(file, "Rom 3 Tage Mai.md");
    expect(row.classList.contains("is-loading")).toBe(false);
  });

  it("names a chat without a title by its question", async () => {
    const { app, file } = boot({ title: "" });
    await app.chatDownload.save("a");
    expect(app.saveFile).toHaveBeenCalledWith(file, "Which train.md");
  });

  it("writes the file itself for a chat on the user's computer, once that one answers", async () => {
    const { app, window, file, row } = boot();
    app.connect = { chat: () => ({ device: "d" }) };
    app.connectChats = { reach: vi.fn(async () => true) };
    app.connectExport = { file: vi.fn(async () => file) };
    await app.chatDownload.save("a");
    expect(app.connectExport.file).toHaveBeenCalledWith("a", "Rom: 3 Tage / Mai?");
    expect(app.saveFile).toHaveBeenCalledWith(file, "Rom 3 Tage Mai.md");
    // Its part of the page did not come, which later.js has said.
    app.connectExport.file.mockResolvedValueOnce(undefined);
    await app.chatDownload.save("a");
    expect(app.saveFile).toHaveBeenCalledTimes(1);
    // Away: the way to it has said so already.
    app.connectChats.reach.mockResolvedValue(false);
    await app.chatDownload.save("a");
    expect(app.connectExport.file).toHaveBeenCalledTimes(2);
    expect(window.fetch).not.toHaveBeenCalled();
    expect(app.showPopup).not.toHaveBeenCalled();
    expect(row.classList.contains("is-loading")).toBe(false);
  });

  it("is offered for the open chat once the list has it, wherever it lives", () => {
    const { app } = boot();
    expect(app.chatDownload.openChat()).toBe("");
    app.runRegistry = { visible: () => null, getSelectedConversationIdentity: () => ({ bookmarkId: "a" }) };
    expect(app.chatDownload.openChat()).toBe("a");
    app.connect = { chat: () => ({ device: "d" }) };
    expect(app.chatDownload.openChat()).toBe("a");
    delete app.connect;
    app.runRegistry.visible = () => ({ bookmark: { id: "not_saved_yet" } });
    expect(app.chatDownload.openChat()).toBe("");
  });

  it("says so when it failed", async () => {
    const { app, row } = boot({ status: 500 });
    await app.chatDownload.save("a");
    expect(app.saveFile).not.toHaveBeenCalled();
    expect(app.showPopup).toHaveBeenCalledWith("The chat couldn’t be downloaded. Try again.");
    expect(row.classList.contains("is-loading")).toBe(false);
  });
});
