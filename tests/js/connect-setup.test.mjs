import { expect, it, vi, onTestFinished } from "vitest";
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
    firstReady: ([id], key) => devices.find(item => item.id === key)?.providers[id]?.state === "ready" ? { id } : null,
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
    firstReady: ([id]) => pc.providers[id].state === "ready" ? { id } : null,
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

const available = id => ({ state: "ready", models: [{ id, label: id.toUpperCase() }] });
const machine = (more = {}) => ({ id: "mac", name: "Kitchen Mac", platform: "macos", online: true, version: "1.1.0",
  providers: { claude: available("opus"), chatgpt: available("gpt") }, ...more });

async function wizard(devices, { hash = "", welcomed = false, settings = false, apps = { mac: "/test.dmg" }, plans = ["claude", "chatgpt"] } = {}) {
  const calls = [];
  const { window: w, document } = loadScripts([
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/connect.js", "static/js/connect-desktop.js",
    "static/js/connect-scene.js", "static/js/connect-setup.js", "static/js/desktop-pairing.js",
  ], { body: settings ? '<div id="ownPlansSettings"></div>' : "", before(win) {
    win.history.replaceState(null, "", "/app" + hash);
    win.auth = { currentUser: { uid: "u", getIdToken: async () => "test" } };
    win.App = { agentChat: { choosePlan: vi.fn() }, userSettings: { status: () => ({ loaded: true }), get: () => welcomed, set: () => { welcomed = true; } },
      withRequestDeadline: run => run(new AbortController().signal), readJson: response => response.json(), confirm: async () => true };
    win.fetch = vi.fn(async (url, init) => {
      calls.push(init.method + " " + url);
      return Response.json({ devices, providers: plans, apps });
    });
  } });
  const { App } = w;
  App.connect.setAccess("u", Object.fromEntries(plans.map(plan => [plan, true])));
  const refresh = () => App.connect.load({ force: true });
  await refresh();
  onTestFinished(() => new Promise(resolve => setImmediate(resolve)));
  const dialog = () => document.querySelector("#connectDialog");
  const open = options => { App.connectSetup.open(options); return dialog(); };
  const button = name => [...dialog().querySelectorAll("button:not([hidden])")].find(el => el.textContent === name || el.lastChild?.textContent === name);
  return { w, App, document, dialog, open, refresh, button, calls };
}

it("starts the ChatGPT plan just connected even when Claude is first in the provider list", async () => {
  const mac = machine();
  mac.providers.chatgpt = { state: "signed_out" };
  const { App, open, button, refresh } = await wizard([mac]);
  open({ device: mac.id });
  button("Continue with ChatGPT").click();
  mac.providers.chatgpt = available("gpt");
  await refresh();
  button("Get started").click();
  button("Got it").click();
  expect(App.agentChat.choosePlan.mock.calls[0][0].model_id).toBe("plan:chatgpt:gpt");
});

it("asks which ready plan to start and does not greet a Claude user with ChatGPT", async () => {
  const { App, open, button } = await wizard([machine()]);
  const dialog = open({ device: "mac" });
  expect(dialog.textContent).toContain("Which plan do you want to start with?");
  expect(button("Get started")).toBeUndefined();
  dialog.querySelector("[data-focus=use-claude]").click();
  button("Get started").click();
  expect(App.agentChat.choosePlan.mock.calls[0][0].plan).toBe("claude");
});

it("withdraws a greeting if the chosen plan stops working and never substitutes another", async () => {
  const mac = machine();
  const { App, open, button, refresh } = await wizard([mac]);
  const dialog = open({ plan: "chatgpt" });
  button("Get started").click();
  mac.providers.chatgpt.state = "limited";
  await refresh();
  expect(dialog.textContent).not.toContain("You’re using your ChatGPT plan");
  App.modalDialog.close(dialog);
  expect(App.agentChat.choosePlan).not.toHaveBeenCalled();
});

it("explains an empty model list, reloads it and starts only with a real model", async () => {
  const mac = machine();
  mac.providers.chatgpt.models = [];
  const { open, button, calls } = await wizard([mac], { plans: ["chatgpt"], welcomed: true });
  const dialog = open({ device: "mac" });
  expect(dialog.textContent).not.toMatch(/Everything is ready|Get started/);
  expect(dialog.textContent).toContain("No models");
  await new Promise(resolve => setImmediate(resolve));
  const count = calls.length;
  mac.providers.chatgpt = available("gpt");
  button("Reload models").click();
  await vi.waitFor(() => expect(button("Get started")).toBeTruthy());
  expect(calls.length).toBeGreaterThan(count);
});

it.each(["usage", "resets_at"])("shows a real reset from %s and offers another ready plan explicitly", async field => {
  const mac = machine(), later = Date.now() + 3600000;
  Object.assign(mac.providers.chatgpt, { state: "limited", resets_at: later,
    usage: field === "usage" ? [{ window: "five_hour", used: 1, resets_at: new Date(later + 600000).toISOString() }] : [] });
  const { App, open, button } = await wizard([mac]);
  const dialog = open({ plan: "chatgpt" });
  expect(dialog.textContent).not.toMatch(/Everything is ready|Get started/);
  expect(dialog.textContent).toContain(App.format.time(later + (field === "usage" ? 600000 : 0)));
  dialog.querySelector("[data-focus=use-claude]").click();
  button("Get started").click();
  expect(App.agentChat.choosePlan.mock.calls[0][0].plan).toBe("claude");
});

it.each([1, 2])("asks before using one of %i existing computers from the setup link", async count => {
  const pcs = Array.from({ length: count }, (_, n) => machine({ id: "pc" + n, platform: "windows", name: "Studio " + n,
    providers: { chatgpt: { state: "signed_out" } } }));
  const { button, dialog, calls } = await wizard(pcs, { hash: "#connect", plans: ["chatgpt"] });
  expect(button("Continue with ChatGPT")).toBeUndefined();
  expect(dialog().textContent).toContain("Connect this Mac");
  button("Studio 0").click();
  expect(dialog().textContent).toContain("Studio 0");
  button("Continue with ChatGPT").click();
  await vi.waitFor(() => expect(calls).toContain("POST /agent/connect/devices/pc0/providers/chatgpt/login"));
});

it("clears the previous refusal in Settings as well as setup as soon as the other account is requested", async () => {
  const mac = machine();
  mac.providers.chatgpt = { state: "error", detail: "not_eligible", account: "old…@example.org" };
  const { document, open, button } = await wizard([mac], { settings: true });
  open({ plan: "chatgpt" });
  button("Other account").click();
  expect(document.body.textContent).not.toMatch(/old…|hasn’t enabled/);
});

it("switches accounts without signing out first or showing the old account during the request", async () => {
  const mac = machine();
  mac.providers.chatgpt.account = "old…@example.org";
  const { App, calls, document } = await wizard([mac], { settings: true });
  void App.connectSetup.switchAccount("mac");
  await new Promise(resolve => setImmediate(resolve));
  expect(calls.filter(call => call.includes("/providers/"))).toEqual(["POST /agent/connect/devices/mac/providers/chatgpt/login"]);
  expect(document.body.textContent).not.toContain("old…");
});

it.each(["already", "optional", "required"])("recognizes the right updated Mac (%s)", async mode => {
  const mac = machine({ available_version: mode === "optional" ? "1.2.0" : "", update_required: mode === "required" });
  const { App, dialog, refresh } = await wizard([mac]);
  App.connectSetup.update();
  if (mode !== "already") {
    expect(dialog().dataset.view).toBe("update");
    mac.online = false;
    mac.available_version = "";
    await refresh();
    expect(dialog().dataset.view).toBe("update");
    Object.assign(mac, { online: true, update_required: false, version: "1.2.0" });
    await refresh();
  }
  expect(dialog().dataset.view).toBe("connected");
});

it("provides an exit from waiting for a stalled desktop update", async () => {
  const { w, App, dialog, refresh } = await wizard([machine({ available_version: "1.2.0" })]);
  App.connectSetup.update();
  dialog().addEventListener("click", event => event.preventDefault());
  dialog().querySelector("[data-main]").click();
  await new Promise(resolve => setTimeout(resolve, 10));
  const then = w.Date.now();
  vi.spyOn(w.Date, "now").mockReturnValue(then + 125000);
  await refresh();
  expect(dialog().textContent).toContain("Open the app again");
});

it("waits for the access question even after the initial grace period", async () => {
  const mac = machine({ online: false, awaiting: "access" });
  const { open, refresh } = await wizard([mac]);
  const dialog = open({ device: mac.id });
  expect(dialog.textContent).toContain("Choose on Kitchen Mac");
  expect(dialog.textContent).not.toContain("reachable");
  Object.assign(mac, { online: true, awaiting: "" });
  await refresh();
  expect(dialog.textContent).toContain("Everything is ready");
});

it.each([
  ["mac", "/opt/C'ode $(whoami)/claude", "'/opt/C'\\''ode $(whoami)/claude' auth login"],
  ["windows", "C:\\User's Files\\$HOME\\claude.exe", "& 'C:\\User''s Files\\$HOME\\claude.exe' auth login"],
])("quotes the reported Claude path on %s and refreshes it", async (platform, path, command) => {
  const mac = machine({ platform });
  mac.providers.claude = { state: "signed_out", path };
  const { open, refresh } = await wizard([mac]);
  const dialog = open({ plan: "claude" });
  expect(dialog.querySelector("code").textContent).toBe(command);
  mac.providers.claude.path = "bad\nline";
  await refresh();
  expect(dialog.querySelector("code").textContent).toContain(".local/bin/claude");
});

it.each(["closed", "replaced"])("discards a late desktop pairing after setup is %s", async mode => {
  const { w, App, dialog, open } = await wizard([]);
  const pending = Promise.withResolvers(), keep = vi.fn();
  App.connectDesktop.go = vi.fn();
  w.fetch.mockReturnValueOnce(pending.promise);
  const run = App.desktopPairing.run({ call: { port: 49152, state: "a".repeat(64) }, current: () => true, keep });
  dialog().querySelector("[data-main]").click();
  await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledWith("/agent/connect/pairings", expect.objectContaining({ method: "POST" })));
  if (mode === "closed") App.modalDialog.close(dialog());
  else open({ another: true });
  pending.resolve(Response.json({ pairing_id: "fresh", code: "ABCDE-23456" }));
  await run;
  expect(App.connectDesktop.go).not.toHaveBeenCalled();
  expect(keep).toHaveBeenLastCalledWith(null);
  expect(w.fetch).toHaveBeenCalledWith("/agent/connect/pairings/fresh", expect.objectContaining({ method: "DELETE" }));
});
