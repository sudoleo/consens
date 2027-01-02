import { expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

it("keeps a second computer's approval separate from a late refresh of the first", async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const refresh = vi.fn(id => id === "mac" ? first.promise : Promise.resolve(true));
  const { window: { App }, document } = loadScripts([
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/connect-scene.js", "static/js/connect-approve.js",
  ], { before(win) {
    win.App = {
      connect: {
        user: () => "owner", subscribe() {}, deviceName: id => id, devices: () => [],
        ask: id => id === "mac" ? Promise.resolve({ state: "allowed" }) : second.promise,
      },
      connectKey: { name: () => "Phone", of: async () => ({ id: "phone" }) },
      connectAccess: { keyed: () => true, refresh, of: () => ({ key: { state: "unknown" } }) },
    };
  } });
  const previous = App.connectApprove.open("mac");
  await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
  const current = App.connectApprove.open("pc");
  expect(await previous).toBe(false);
  first.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  expect(document.querySelector(".approve-state").textContent).toBe("Waiting for pc");
  expect(refresh).not.toHaveBeenCalledWith("pc", expect.anything());
  second.resolve({ state: "waiting", code: "1234" });
  await vi.waitFor(() => expect(document.querySelector(".approve-code").textContent).toBe("1234"));
  document.querySelector(".approve-dialog .connect-close").click();
  expect(await current).toBe(false);
});

it("has the switch for fast answers only where the program knows it and ChatGPT is signed in there", async () => {
  const own = { status: "ready", fast: false, key: { state: "allowed" } }, hurry = vi.fn(async () => {});
  const { window: { App } } = loadScripts(["static/js/app-core.js", "static/js/connect-approve.js"], { before(win) {
    win.App = { connect: { user: () => "owner", subscribe() {}, deviceName: id => id, devices: () => [] }, connectAccess: { of: () => own, hurry } };
  } });
  const device = { id: "mac", online: true, providers: { chatgpt: { state: "ready" } } };
  const row = () => App.connectApprove.habits(device, { switchRow: (_, name, label, note, on, run) => ({ name, on, run }) })[0];
  expect(row()).toMatchObject({ name: "fast", on: false });
  await row().run(true);
  await row().run(false);
  expect(hurry.mock.calls).toEqual([["mac", true], ["mac", false]]);
  device.providers.chatgpt.state = "signed_out";
  expect(row()).toBeUndefined();
  // On, it can always be turned off.
  own.fast = true;
  expect(row()).toMatchObject({ on: true });
  own.fast = null;
  device.providers.chatgpt.state = "ready";
  expect(row()).toBeUndefined();
});

it("asks only the computer for access, describes the result and leaves older versions alone", async () => {
  const own = { status: "ready", most: "own", folders: [], devices: [], key: {} };
  const askThere = vi.fn();
  const { window: { App }, document } = loadScripts(["static/js/app-core.js", "static/js/app-text.js", "static/js/connect-scene.js", "static/js/connect-approve.js"], {
    before(win) {
      win.App = { connect: { subscribe() {}, deviceName: () => "Office PC" }, connectAccess: { of: () => own, refresh() {}, askThere } };
    },
  });
  const node = (tag, style, value) => {
    const element = document.createElement(tag);
    element.className = style;
    element.textContent = value || "";
    return element;
  };
  const action = (_, id, text, run) => {
    const b = node("button", id, text);
    b.addEventListener("click", run);
    return b;
  };
  const rows = () => App.connectApprove.rows({ id: "desktop", online: true }, { node, action, data: node, rerender() {} });
  expect(rows()).toHaveLength(0);
  own.accessWindow = "ready";
  const [row] = rows();
  expect(row.textContent).toContain("New folder");
  expect(row.querySelector("button").textContent).toBe("Change access");
  row.querySelector("button").click();
  expect(askThere).toHaveBeenCalledExactlyOnceWith("desktop", "access");
  own.asking = "access";
  expect(rows()[0].textContent).toMatch(/consens window/);
  own.asking = "";
  own.local = { retry: Date.now() + 1800000 };
  own.most = "all";
  const at = new Date(Math.ceil(own.local.retry / 1000) * 1000);
  expect(rows()[0].textContent).toContain(`again at ${App.format.time(at)}:${String(at.getSeconds()).padStart(2, "0")}.Use only a new folder`);
  own.local = {};
  for (const [status, message] of [["away", /Open consens directly on this computer/], ["timeout", /Time ran out/], ["cancelled", /unchanged/]]) {
    own.accessWindow = status;
    expect(rows()[0].textContent).toMatch(message);
  }
});

it("only asks for Full auto at the computer and still offers to turn it off on older versions", async () => {
  const own = { status: "ready", most: "folder", fullAuto: false, key: { state: "allowed" } };
  const askThere = vi.fn(), ask = vi.fn();
  const { window: { App } } = loadScripts(["static/js/app-core.js", "static/js/connect-approve.js"], { before(win) {
    win.App = { connect: { subscribe() {}, ask }, connectAccess: { of: () => own, refresh() {}, askThere } };
  } });
  const row = () => App.connectApprove.habits({ id: "mac", online: true }, { switchRow: (_, name, label, note, on, run) => ({ name, on, run }) })[0];
  expect(row()).toBeUndefined();
  own.accessWindow = "ready";
  for (own.most of ["own", "folder"]) expect(row().on).toBe(false);
  await row().run(true);
  expect(askThere).toHaveBeenCalledExactlyOnceWith("mac", "access");
  expect(ask).not.toHaveBeenCalled();
  own.fullAuto = true;
  delete own.accessWindow;
  await row().run(false);
  expect(ask).toHaveBeenCalledExactlyOnceWith("mac", "POST", "/access/auto", { on: false }, { sign: false });
});
