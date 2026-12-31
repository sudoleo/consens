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
  const own = { status: "ready", fast: false, key: { state: "allowed" } }, ask = vi.fn(async () => ({})), refresh = vi.fn(async () => {});
  const { window: { App } } = loadScripts(["static/js/app-core.js", "static/js/connect-approve.js"], { before(win) {
    win.App = { connect: { user: () => "owner", subscribe() {}, deviceName: id => id, devices: () => [], ask }, connectAccess: { of: () => own, refresh, unproven: () => "" } };
  } });
  const device = { id: "mac", online: true, providers: { chatgpt: { state: "ready" } } };
  const row = () => App.connectApprove.habits(device, { switchRow: (_, name, label, note, on, run) => ({ name, on, run }) })[0];
  expect(row()).toMatchObject({ name: "fast", on: false });
  await row().run(true);
  await row().run(false);
  expect(ask.mock.calls).toEqual([["mac", "POST", "/fast", { on: true }, { sign: true }], ["mac", "POST", "/fast", { on: false }, { sign: false }]]);
  expect(refresh).toHaveBeenCalledTimes(2);
  device.providers.chatgpt.state = "signed_out";
  expect(row()).toBeUndefined();
  // On, it can always be turned off.
  own.fast = true;
  expect(row()).toMatchObject({ on: true });
  own.fast = null;
  device.providers.chatgpt.state = "ready";
  expect(row()).toBeUndefined();
});
