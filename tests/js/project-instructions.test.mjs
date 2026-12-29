/**
 * A project's instructions (static/js/project-instructions.js): one dialog,
 * saved at once and handed back when the server refuses them; a glyph in the
 * chats they apply to.
 */

import { describe, expect, it, vi } from "vitest";

import { expectWordSelection, pressKey } from "./helpers/composition.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

const CAR = "p_aaaaaaaaaaaa";
const TAX = "p_bbbbbbbbbbbb";

async function boot({ stored = "Prices in euros.", phone = false } = {}) {
  const requests = [];
  const server = { stored: { [CAR]: stored, [TAX]: "" }, refuse: null };
  const { window, document } = loadScripts([
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/chat-list.js", "static/js/chat-projects.js",
    "static/js/project-instructions.js",
  ], {
    body: `<div class="app-top-actions"><button id="temporaryChatButton"></button></div>
      <div id="bookmarksContainer">
        <div class="bookmark is-active" data-id="golf"><p>Golf</p></div>
        <div class="bookmark" data-id="plain"><p>Plain</p></div>
      </div>`,
    before(win) {
      win.matchMedia = (query) => ({ matches: phone && query.includes("640"), addEventListener() {} });
      win.bookmarksData = [
        { id: "golf", timestamp: "2026-12-20T10:00:00Z", project_id: CAR },
        { id: "plain", timestamp: "2026-12-20T10:00:00Z", project_id: null },
      ];
      win.auth = { currentUser: { uid: "u", getIdToken: async () => "token" } };
      win.App = { toast: vi.fn(), authState: { generation: 1 } };
      win.fetch = vi.fn(async (path, options) => {
        const body = options.body ? JSON.parse(options.body) : null;
        requests.push([options.method, path, body]);
        const id = path.split("/")[2];
        if (server.refuse) return { ok: false, status: server.refuse, json: async () => ({ error: "no", code: server.code }) };
        if (options.method === "PUT") server.stored[id] = body.instructions;
        return { ok: true, status: 200, json: async () => ({ instructions: server.stored[id], bookmarks: [] }) };
      });
    },
  });
  window.App.showPopup = vi.fn();
  await window.App.chatProjects.adopt([
    { id: CAR, name: "Car", instructions: Boolean(stored) }, { id: TAX, name: "Tax", instructions: false },
  ]);
  window.App.chatList.sync();
  const field = () => document.getElementById("projectInstructionsInput");
  const dialog = () => document.getElementById("projectInstructionsDialog");
  const submit = () => dialog().querySelector("form")
    .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  return { window, document, requests, server, field, dialog, submit, app: window.App };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a project's instructions", () => {
  it("waits for a text it does not have yet and opens at once with one it knows", async () => {
    const { app, field, dialog } = await boot();
    app.projectInstructions.open(CAR);
    expect(dialog().open).toBe(true);
    expect(field().readOnly).toBe(true);
    await settle();
    expect(field().readOnly).toBe(false);
    expect(field().value).toBe("Prices in euros.");

    app.modalDialog.close(dialog());
    app.projectInstructions.open(CAR);
    expect(field().value).toBe("Prices in euros.");
    expect(field().readOnly).toBe(false);
  });

  it.each(["ctrlKey", "metaKey"])("keeps instructions through word selection with %s", async modifier => {
    const { app, field, dialog, requests } = await boot({ stored: "" });
    app.projectInstructions.open(CAR);
    const keys = { [modifier]: true };
    field().value = "日本語で回答";
    expectWordSelection(field(), ["Enter"], keys);
    await settle();
    expect(dialog().open).toBe(true);
    expect(requests.some(([method]) => method === "PUT")).toBe(false);
    expect(pressKey(field(), "Enter", keys)).toBe(true);
    await settle();
    expect(requests.at(-1)).toEqual(["PUT", `/projects/${CAR}/instructions`, { instructions: "日本語で回答" }]);
  });

  it("closes on Save, says so to the chat at once and sends the text", async () => {
    const { app, document, field, dialog, submit, requests } = await boot({ stored: "" });
    expect(document.getElementById("projectInstructionsButton")).toBeNull();
    app.projectInstructions.open(CAR);
    expect(field().readOnly).toBe(false);
    field().value = "  I drive a Golf.  ";
    submit();
    expect(dialog().open).toBe(false);
    expect(document.getElementById("projectInstructionsButton").hidden).toBe(false);
    await settle();
    expect(requests.at(-1)).toEqual(["PUT", `/projects/${CAR}/instructions`, { instructions: "I drive a Golf." }]);
    // An unchanged text sends nothing.
    const count = requests.length;
    app.projectInstructions.open(CAR);
    submit();
    await settle();
    expect(requests.slice(count).map(([method]) => method)).toEqual(["GET"]);
  });

  it("gives refused words back to be tried again", async () => {
    const { app, document, field, dialog, submit, server } = await boot({ stored: "" });
    app.projectInstructions.open(CAR);
    await settle();
    field().value = "A long thought.";
    server.refuse = 500;
    submit();
    await settle();
    expect(app.chatProjects.hasInstructions(CAR)).toBe(false);
    expect(document.getElementById("projectInstructionsButton").hidden).toBe(true);
    const notice = app.toast.mock.calls[0][0];
    expect(notice.tone).toBe("error");
    server.refuse = null;
    notice.action.onAction();
    await settle();
    expect(dialog().open).toBe(true);
    expect(field().value).toBe("A long thought.");
    submit();
    await settle();
    expect(server.stored[CAR]).toBe("A long thought.");
  });

  it("takes a project away that another tab deleted", async () => {
    const { app, dialog, server } = await boot();
    server.refuse = 404;
    server.code = "project_not_found";
    app.projectInstructions.open(CAR);
    await settle();
    expect(dialog().open).toBe(false);
    expect(app.chatProjects.known(CAR)).toBe(false);
    expect(app.showPopup).toHaveBeenCalledTimes(1);
  });

  it("shows the glyph only in a chat its instructions apply to, and never on a phone", async () => {
    const { document, app } = await boot();
    const button = () => document.getElementById("projectInstructionsButton");
    expect(button().hidden).toBe(false);
    document.querySelector('[data-id="golf"]').classList.remove("is-active");
    document.querySelector('[data-id="plain"]').classList.add("is-active");
    app.chatList.sync();
    expect(button().hidden).toBe(true);
    // A new chat started in the project has them too.
    app.chatProjects.newChat(CAR);
    expect(button().hidden).toBe(false);
    app.chatProjects.newChat(TAX);
    expect(button().hidden).toBe(true);

    const onPhone = await boot({ phone: true });
    expect(onPhone.document.getElementById("projectInstructionsButton")).toBeNull();
  });
});
