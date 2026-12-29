import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const pdf = { name: "report.pdf", mime: "application/pdf", size: 3, data: "UERG" };
const settle = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

// The app's inbox as the bridge answers for it.
function page({ drops = [], uid = "u1", known = true, reaches = true, capable = true } = {}) {
  const auth = { known, uid };
  const state = { reaches, drops: [...drops] };
  const said = [];
  const calls = {
    ask: vi.fn(), add: vi.fn(), started: vi.fn(), login: vi.fn(),
    sharedItems: vi.fn(async (action, id) => {
      said.push(id === undefined ? action : `${action} ${id}`);
      if (action === "take") return state.drops[0] || { files: [] };
      if (action === "done") state.drops = state.drops.filter(drop => drop.id !== id);
      if (action === "clear") state.drops = [];
      return { files: [] };
    }),
  };
  const { window } = loadScripts(["static/js/native-entry.js", "static/js/native-shared.js"], {
    body: `<button id="newRunButton"></button><textarea id="questionInput"></textarea>`,
    before(window) {
      Object.defineProperty(window.document, "readyState", { value: "complete" });
      window.App = {
        native: { can: name => capable && name === "shared-items", sharedItems: calls.sharedItems, pickedFile: file => ({ name: file.name }) },
        nativeNavigation: { current: () => "chat", reach: () => state.reaches },
        composer: { isStartScreen: () => true },
        composerInvite: { ask: calls.ask },
        attachments: { add: calls.add },
        openAuthModal: calls.login,
        authState: auth,
      };
    },
  });
  return {
    ...calls, said, state, input: window.document.getElementById("questionInput"),
    arrive: () => !window.dispatchEvent(new window.CustomEvent("consens-native:enter", { cancelable: true, detail: { view: "shared" } })),
    async account(next) {
      Object.assign(auth, { known: true, uid: next });
      window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: next } }));
      await settle();
    },
  };
}

describe("what other apps shared", () => {
  it("goes into the field, in order, and the app lets go of each only then", async () => {
    const p = page({ drops: [{ id: "a", text: "https://example.org/", files: [] }, { id: "b", files: [pdf, { ...pdf, name: "2.pdf" }] }] });
    p.ask.mockImplementation(() => p.said.push("placed"));
    expect(p.arrive()).toBe(true);
    await settle();
    expect(p.ask.mock.calls).toEqual([["https://example.org/"]]);
    expect(p.add.mock.calls).toEqual([[[{ name: "report.pdf" }, { name: "2.pdf" }], "opened"]]);
    expect(p.said).toEqual(["take", "placed", "done a", "take", "done b", "take"]);
  });

  it("waits for the sign-in and asks for it once", async () => {
    const p = page({ drops: [{ id: "a", text: "Hello", files: [] }], uid: "" });
    p.arrive();
    await settle();
    expect(p.login).toHaveBeenCalledOnce();
    expect(p.login.mock.calls[0][3]).toEqual({ lead: "Log in to add what you shared." });
    expect(p.sharedItems).not.toHaveBeenCalled();
    await p.account("");
    expect(p.login).toHaveBeenCalledOnce();
    await p.account("u1");
    expect(p.ask).toHaveBeenCalledWith("Hello");
    expect(p.said).not.toContain("clear");
  });

  it("waits until the account is known before it asks anything", async () => {
    const p = page({ drops: [{ id: "a", text: "Hello", files: [] }], uid: "", known: false });
    p.arrive();
    await settle();
    expect(p.login).not.toHaveBeenCalled();
    await p.account("u1");
    expect(p.login).not.toHaveBeenCalled();
    expect(p.ask).toHaveBeenCalledOnce();
  });

  it("lets a dialog be answered first", async () => {
    const p = page({ drops: [{ id: "a", text: "Hello", files: [] }], reaches: false });
    expect(p.arrive()).toBe(true);
    await settle(20);
    expect(p.sharedItems).not.toHaveBeenCalled();
    p.state.reaches = true;
    await settle(600);
    expect(p.ask).toHaveBeenCalledOnce();
  });

  it("keeps a share when the field becomes disabled during the native read", async () => {
    const p = page({ drops: [{ id: "a", text: "Hello" }] });
    p.arrive();
    p.input.disabled = true;
    await settle();
    expect(p.said).toEqual(["take"]);
    p.input.disabled = false;
    await vi.waitFor(() => expect(p.said).toContain("done a"), { timeout: 2000 });
    expect(p.ask.mock.calls).toEqual([["Hello"]]);
  });

  it("checks again if another share arrives while an empty reply is on its way", async () => {
    const p = page();
    p.arrive();
    p.state.drops.push({ id: "b", text: "Second" });
    p.arrive();
    await settle();
    expect(p.ask.mock.calls).toEqual([["Second"]]);
    expect(p.said).toEqual(["take", "take", "done b", "take"]);
  });

  it("takes a share once, however often the app says that it waits", async () => {
    const p = page({ drops: [{ id: "a", text: "Hello", files: [] }] });
    p.arrive();
    p.arrive();
    await settle();
    p.arrive();
    await settle();
    expect(p.ask).toHaveBeenCalledOnce();
  });

  it("leaves nothing for the next account", async () => {
    const p = page();
    p.arrive();
    await settle();
    await p.account("");
    expect(p.said.at(-1)).toBe("clear");
  });

  it("is nothing an older app is asked for", async () => {
    const p = page({ capable: false });
    expect(p.arrive()).toBe(false);
    await p.account("");
    expect(p.sharedItems).not.toHaveBeenCalled();
  });
});
