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

function setup(plan = "chatgpt") {
  const devices = ["mac", "pc"].map(id => ({
    id, online: true, installs: 2, providers: { [plan]: { state: "signed_out", detail: "" } },
  }));
  let changed;
  const connect = {
    PROVIDERS: {
      chatgpt: { name: "ChatGPT", family: "openai" },
      gemini: { name: "Gemini", program: "Antigravity CLI", installs: 2, signsIn: 2, setup: "https://example.org" },
    },
    allowed: () => [plan], devices: () => devices, status: () => "ready", handheld: () => true,
    systemOf: () => "mac", title: (node, text) => Object.assign(node, { textContent: text }),
    subscribe(fn) { changed = fn; }, load: vi.fn(async () => true), request: vi.fn(), ask: vi.fn(),
  };
  const { window, document } = loadScripts([
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/connect-scene.js", "static/js/connect-setup.js",
  ], { before(win) { win.App = { connect, userSettings: { get: () => true } }; } });
  const open = device => window.App.connectSetup.open({ device });
  open("mac");
  const dialog = document.querySelector("#connectDialog");
  return { dialog, open, connect, devices, changed, App: window.App, provider: devices[0].providers[plan] };
}

it.each([
  ["not_eligible", "Other account"],
  ["cancelled", "Continue with ChatGPT"],
  ["provider_error", "That didn’t work. Try again."],
])("ends the ChatGPT waiting screen when the computer reports %s", async (detail, expected) => {
  const { dialog, changed, provider } = setup();
  dialog.querySelector("[data-focus=login]").click();
  provider.state = "signing_in";
  changed();
  expect(dialog.textContent).toContain("Open again");
  Object.assign(provider, { state: "signed_out", detail });
  changed();
  await Promise.resolve();
  expect(dialog.textContent).toContain(expected);
  expect(dialog.textContent).not.toContain("Open again");
});

it("keeps a phone's ChatGPT sign-in on the computer where it began", async () => {
  const { dialog, open, App } = setup();
  dialog.querySelector("[data-focus=login]").click();
  App.modalDialog.close(dialog);
  open("pc");
  await Promise.resolve();
  expect(dialog.textContent).toContain("Continue with ChatGPT");
});

it("replaces the old app warning with Install once the updated computer reports Gemini", () => {
  const { dialog, provider, devices, changed } = setup("gemini");
  Object.assign(provider, { state: "absent", unheard: true });
  devices[0].installs = 1;
  changed();
  expect(dialog.textContent).toContain("out of date");
  delete provider.unheard;
  devices[0].installs = 2;
  changed();
  expect(dialog.querySelector("[data-focus=install-gemini]")?.textContent).toBe("Install");
});

it("does not start Google sign-in after setup was closed while awaiting device approval", async () => {
  const { dialog, connect, App } = setup("gemini");
  const approval = Promise.withResolvers();
  App.connectAccess = { ready: () => approval.promise, of: () => null, refresh: async () => {} };
  dialog.querySelector("[data-focus=login-gemini]").click();
  App.modalDialog.close(dialog);
  approval.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  expect(connect.ask).not.toHaveBeenCalled();
});

it("waits through ChatGPT's account check after retrying with another account", () => {
  const { dialog, provider, changed } = setup();
  provider.detail = "not_eligible";
  changed();
  dialog.querySelector("[data-focus=login]").click();
  changed();
  expect(dialog.textContent).toContain("Open again");
  Object.assign(provider, { state: "signing_in", detail: "" });
  changed();
  provider.state = "signed_out";
  changed();
  expect(dialog.textContent).toContain("Open again");
  Object.assign(provider, { state: "ready", account: "first" });
  changed();
  expect(dialog.textContent).toContain("first");
  provider.account = "second";
  changed();
  expect(dialog.textContent).toContain("second");
  expect(dialog.textContent).not.toContain("first");
});

it("starts Gemini once on the selected computer after approval in the open setup", async () => {
  const { dialog, connect, App } = setup("gemini");
  App.connectAccess = { ready: async () => true, of: () => null, refresh: async () => {} };
  dialog.querySelector("[data-focus=login-gemini]").click();
  await vi.waitFor(() => expect(connect.ask).toHaveBeenCalledExactlyOnceWith(
    "mac", "POST", "/providers/gemini/login", {}, { sign: true },
  ));
});

it("names what an update waits for, and keeps the general sentence for an older program", async () => {
  const device = { id: "mac", name: "Laptop", online: true, version: "1.17.4", availableVersion: "1.17.5", providers: { chatgpt: { state: "ready" } } };
  const ask = vi.fn();
  const { document } = loadScripts([
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/popover.js", "static/js/connect-scene.js", "static/js/connect-setup.js",
  ], {
    body: '<dialog><div id="ownPlansSettings"></div></dialog>',
    before(win) {
      win.CSS = { escape: value => value };
      win.App = { connect: {
        PROVIDERS: { chatgpt: { name: "ChatGPT", family: "openai" } }, allowed: () => ["chatgpt"], ofSeveral: named => named,
        user: () => "owner", devices: () => [device], status: () => "ready", handheld: () => false,
        app: () => null, subscribe() {}, load: vi.fn(), request: vi.fn(), ask, leftOf: () => null,
      } };
    },
  });
  const words = async answer => {
    ask.mockReset().mockImplementation(answer);
    document.querySelector(".connect-more").click();
    await new Promise(resolve => setTimeout(resolve));
    const text = document.querySelector(".connect-menu-version").textContent;
    document.querySelector(".connect-more").click();
    return text;
  };
  const held = await words(async () => ({ answers: 7, chats: [{ title: "Cart" }, { title: "" }], projects: ["Shop"], more: 1, viewing: true, other: false }));
  expect(ask).toHaveBeenCalledWith("mac", "GET", "/holding");
  expect(held.split("\n").slice(1)).toEqual(["The update to 1.17.5 waits until this is over:", "• Answer in “Cart”", "• Answer in “Untitled”", "• Running project “Shop”", "• The open browser or simulator beside a chat", "+6"]);
  expect(await words(async () => ({ answers: 0, chats: [], projects: [], more: 0 }))).toContain("installs itself in a moment");
  expect(await words(async () => { throw new Error("not_available"); })).toContain("when no answers or projects are running");
});

it("takes a Windows user from an offline PC to Claude sign-in without another pairing or installation", async () => {
  const claude = { state: "signed_out", detail: "signed_out" };
  const pc = { id: "pc", name: "Desktop", online: false, platform: "windows", installs: 2,
    providers: { claude, chatgpt: { state: "ready" } } };
  let refresh;
  const connect = {
    PROVIDERS: { claude: { name: "Claude", program: "Claude Code", signIn: "https://example.org", installs: 1 },
      chatgpt: { name: "ChatGPT", family: "openai" } },
    allowed: () => ["claude", "chatgpt"], devices: () => [pc], status: () => "ready", handheld: () => false,
    systemOf: platform => platform, title: (node, text) => Object.assign(node, { textContent: text }),
    subscribe(fn) { refresh = fn; }, load: vi.fn(async () => true), request: vi.fn(), ask: vi.fn(),
    guide: () => "", ofSeveral: name => name, app: () => null, leftOf: () => null,
  };
  const { window, document } = loadScripts([
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/connect-scene.js", "static/js/connect-setup.js",
  ], {
    body: '<div id="ownPlansSettings"></div>',
    before(win) { win.App = { connect, copyText: vi.fn(), userSettings: { get: () => true } }; },
  });
  const { App } = window;
  App.connectSetup.open({ plan: "claude" });
  const dialog = document.querySelector("#connectDialog");
  expect(dialog.dataset.view).toBe("away");
  dialog.querySelector("summary").click();
  dialog.querySelector("[data-focus=copy-run]").click();
  expect(App.copyText.mock.calls[0][0]).toBe('& "$HOME/.consens/bin/consens-connect.cmd" run');
  pc.online = true;
  refresh();
  expect(dialog.dataset.view).toBe("claude");
  expect(dialog.textContent).toContain("PowerShell on Desktop");
  expect(dialog.textContent).not.toContain("Get started");
  dialog.querySelector("[data-focus=copy-claude]").click();
  expect(App.copyText.mock.calls[1][0]).toBe('& "$HOME/.local/bin/claude.exe" auth login');
  App.modalDialog.close(dialog);
  document.querySelector("#ownPlansSettings [data-focus=login-claude-pc]").click();
  expect(dialog.dataset.view).toBe("claude");
  claude.state = "ready";
  refresh();
  expect(dialog.dataset.view).toBe("connected");
  expect(dialog.textContent).toContain("Everything is ready");
  expect(connect.request).not.toHaveBeenCalled();
  expect(connect.ask).not.toHaveBeenCalled();
});
