import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it, vi, onTestFinished } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { pressKey } from "./helpers/composition.mjs";

it.each([{ isComposing: true }, { isComposing: false, keyCode: 229 }])(
  "keeps a computer name through word selection (%j) until Enter saves or Escape cancels", async ime => {
    const device = { id: "mac", name: "Laptop", providers: { chatgpt: { state: "ready" } } };
    const request = vi.fn();
    const { window, document } = loadScripts([
      "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/popover.js",
      "static/js/connect-scene.js", "static/js/connect-details.js", "static/js/connect-setup.js",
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
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/connect-scene.js", "static/js/connect-details.js", "static/js/connect-setup.js",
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
  expect(dialog.textContent).not.toContain("consens app");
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
  expect(dialog.querySelector(".connect-plans").textContent).not.toContain("first");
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
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/popover.js", "static/js/connect-scene.js", "static/js/connect-details.js", "static/js/connect-setup.js",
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
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/connect-scene.js", "static/js/connect-details.js", "static/js/connect-setup.js",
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
  sign_in_check: more.installs >= 4 ? 1 : 0, providers: { claude: available("opus"), chatgpt: available("gpt") }, ...more });

async function wizard(devices, { saved, locks, hash = "", help = false, welcomed = false, settings = false, apps = { mac: "/test.dmg" }, plans = ["claude", "chatgpt"] } = {}) {
  const calls = [];
  const { window: w, document } = loadScripts([
    "static/js/app-core.js", "static/js/modal-dialog.js", "static/js/connect.js", "static/js/connect-desktop.js", "static/js/connect-funnel.js",
    "static/js/connect-scene.js", "static/js/connect-details.js", "static/js/connect-setup.js", "static/js/desktop-pairing.js",
  ], { body: settings ? '<div id="ownPlansSettings"></div>' : "", before(win) {
    // The setup starts on a Mac even when jsdom inherits a Linux runner's user agent.
    Object.defineProperty(win.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" });
    if (locks) Object.defineProperty(win.navigator, "locks", { value: locks });
    if (saved) win.sessionStorage.setItem("consensio.connectSwitch.v1", JSON.stringify(saved));
    win.history.replaceState(null, "", "/app" + hash);
    win.auth = { currentUser: { uid: "u", email: "reader@example.invalid", getIdToken: async () => "test" } };
    win.App = { agentChat: { choosePlan: vi.fn() }, userSettings: { status: () => ({ loaded: true }), get: () => welcomed, set: () => { welcomed = true; } },
      withRequestDeadline: run => run(new AbortController().signal), readJson: response => response.json(), confirm: async () => true };
    win.fetch = vi.fn(async (url, init) => {
      calls.push(init.method + " " + url);
      return Response.json({ devices, providers: plans, apps, help });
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
  expect(App.agentChat.choosePlan.mock.calls[0][0].model_id).toBe("plan:chatgpt:gpt");
});

it("asks which ready plan to start and does not greet a Claude user with ChatGPT", async () => {
  const { App, open, button } = await wizard([machine()]);
  const dialog = open({ device: "mac" });
  expect(dialog.textContent).toContain("Which plan do you want to start with?");
  expect(button("Get started")).toBeUndefined();
  dialog.querySelector("[data-focus=use-claude]").click();
  await vi.waitFor(() => expect(dialog.open).toBe(false));
  expect(App.agentChat.choosePlan.mock.calls[0][0].plan).toBe("claude");
});

it("checks a ready plan again before leaving the selection", async () => {
  const mac = machine();
  const { App, open } = await wizard([mac]);
  const dialog = open({ device: "mac" });
  mac.providers.claude.account = "other@example.org";
  dialog.querySelector("[data-focus=use-claude]").click();
  await vi.waitFor(() => expect(dialog.textContent).toContain("Your plan has changed"));
  expect(dialog.open).toBe(true);
  expect(App.agentChat.choosePlan).not.toHaveBeenCalled();
});

it("keeps both plans selectable before starting even after a ChatGPT sign-in", async () => {
  const mac = machine();
  mac.providers.chatgpt = { state: "signed_out" };
  const { App, open, button, refresh } = await wizard([mac]);
  const dialog = open({ device: mac.id, scope: "both" });
  button("Continue with ChatGPT").click();
  mac.providers.chatgpt = available("gpt");
  await refresh();
  expect(dialog.textContent).toContain("You’re using your ChatGPT plan");
  dialog.querySelector("[data-focus=use-claude]").click();
  expect(dialog.querySelector("[data-focus=use-chatgpt]")).toBeTruthy();
  expect(dialog.textContent).toContain("OPUS");
  button("Get started").click();
  expect(App.agentChat.choosePlan.mock.calls[0][0].model_id).toBe("plan:claude:opus");
});

it("withdraws a greeting if the chosen plan stops working and never substitutes another", async () => {
  const mac = machine();
  const { App, open, button, refresh } = await wizard([mac]);
  const dialog = open({ plan: "chatgpt" });
  expect(dialog.textContent).toContain("You’re using your ChatGPT plan");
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
  const mac = machine({ installs: 3 });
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

it("works out the number for the app and the terminal when starting setup (docs/connect.md)", async () => {
  const { w, App } = await wizard([]);
  App.connectKey = {
    of: async () => ({ id: "00112233445566778899aabbccddeeff", spki: "public" }),
    name: () => "tab",
    sum: async text => createHash("sha256").update(text).digest("hex"),
  };
  w.fetch.mockResolvedValueOnce(Response.json({ code: "K7QXM-3PRTA" })).mockResolvedValueOnce(Response.json({ code: "" }));
  expect((await App.connectSetup.newPairing({ challenge: "a".repeat(64) })).number).toBe("9470 9092");
  expect((await App.connectSetup.newPairing()).number).toBe("");
});

const PRINT = "a".repeat(64);
const pageKey = { sum: async () => PRINT, of: async () => ({ spki: "public", id: "00112233445566778899aabbccddeeff" }), name: () => "tab" };
/** The server of a desktop setup: one code, and what the app has said about it. */
function pairing(w, App, made = Response.json({ pairing_id: "fresh", code: "ABCDE-23456" })) {
  const list = w.fetch.getMockImplementation(), server = { status: "waiting", step: "window" };
  App.connectKey = pageKey;
  w.fetch.mockImplementation(async (url, init) => url.endsWith("/pairings") ? made
    : url.includes("/pairings/") ? Response.json(init.method === "DELETE" ? {} : server) : list(url, init));
  return server;
}
const takenBack = ["/agent/connect/pairings/fresh", expect.objectContaining({ method: "DELETE" })];

it("keeps a comparison until the app or the user ends it, including across a new page", async () => {
  const { w, App, dialog } = await wizard([]);
  pairing(w, App);
  const keep = vi.fn(), navigate = vi.fn();
  App.desktopPairing.run({ call: { port: 49152, state: PRINT }, leave: 0, current: () => true, keep, navigate });
  dialog().querySelector("[data-main]").click();
  await vi.waitFor(() => expect(dialog().querySelector(".connect-comparison")).toBeTruthy());
  expect(navigate).toHaveBeenCalledExactlyOnceWith(App.desktopPairing.address({ port: 49152, state: PRINT }, "ABCDE-23456", PRINT));
  const saved = keep.mock.calls.at(-1)[0];
  expect(saved).toMatchObject({ state: PRINT, pairing: "fresh", number: expect.stringMatching(/^\d{4} \d{4}$/) });
  expect(JSON.stringify(saved)).not.toContain("ABCDE");
  const next = await wizard([]);
  const server = pairing(next.w, next.App);
  delete server.step;
  const resumed = next.App.desktopPairing.run({ saved, state: PRINT, returned: true, current: () => true, keep, navigate });
  await vi.waitFor(() => expect(next.dialog()?.querySelector(".connect-comparison")?.textContent).toBe(saved.number));
  expect(next.dialog().textContent).toContain("Don’t see the window?");
  next.App.modalDialog.close(next.dialog());
  await resumed;
  expect(next.w.fetch).toHaveBeenCalledWith(...takenBack);
  expect(navigate).toHaveBeenCalledOnce();
});

it("ends this local question when the account changes during comparison", async () => {
  const { w, App, dialog } = await wizard([]);
  pairing(w, App);
  const run = App.desktopPairing.run({ call: { port: 49152, state: PRINT }, leave: 0, current: () => true, keep: vi.fn(), navigate: vi.fn() });
  dialog().querySelector("[data-main]").click();
  await vi.waitFor(() => expect(Boolean(dialog().querySelector(".connect-comparison"))).toBe(true));
  expect(dialog().hasAttribute("data-comparing")).toBe(true);
  w.auth.currentUser = null;
  App.connect.setAccess("", {});
  await run;
  await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledWith("/agent/connect/pairings/fresh", { method: "DELETE", headers: { Authorization: "Bearer test" } }));
});

it.each(["closed", "replaced"])("discards a late desktop pairing after setup is %s", async mode => {
  const { w, App, dialog, open } = await wizard([]);
  const pending = Promise.withResolvers(), keep = vi.fn();
  const navigate = vi.fn();
  pairing(w, App, pending.promise);
  const run = App.desktopPairing.run({ call: { port: 49152, state: PRINT }, leave: 0, current: () => true, keep, navigate });
  await vi.waitFor(() => expect(dialog()?.open).toBe(true));
  dialog().querySelector("[data-main]").click();
  await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledWith("/agent/connect/pairings", expect.objectContaining({ method: "POST" })));
  if (mode === "closed") App.modalDialog.close(dialog());
  else open({ another: true });
  pending.resolve(Response.json({ pairing_id: "fresh", code: "ABCDE-23456" }));
  await run;
  expect(navigate).not.toHaveBeenCalled();
  expect(keep).toHaveBeenLastCalledWith(null);
  expect(w.fetch).toHaveBeenCalledWith(...takenBack);
});

it.each([
  ["is older than what runs", "/files/consens-1.17.20-abcdef0.dmg", false],
  ["does not say its version", "/test.dmg", false],
  ["does not exist", "", false],
  ["is what runs already", "/files/consens-1.17.100-abcdef0.dmg", true],
  ["is newer", "https://files.example.invalid/consens-1.18.0-abcdef0.dmg?x=1", true],
])("offers whoever opened an older download only an app that helps: the file %s", async (_, mac, helps) => {
  const own = machine({ version: "1.17.100" });
  const { App, dialog } = await wizard([own], { apps: { mac } });
  App.connectSetup.update("", "1.17.100");
  expect(dialog().dataset.view).toBe(helps ? "update" : "expired");
  expect(dialog().querySelector("a[data-main]")?.getAttribute("href")).toBe(helps ? mac : undefined);
  if (!helps) expect(dialog().textContent).toContain("keeps running on this computer as it is");
});

it("resumes the selected plan, measures each step once and uses only the model shown for the first question", async () => {
  const devices = [];
  const { App, open, button, refresh } = await wizard(devices);
  const events = [];
  App.trackAppEvent = (name, data) => events.push([name, data.step]);
  const dialog = open();
  expect(dialog.dataset.step).toBe("1");
  dialog.querySelector("input[value=chatgpt]").click();
  button("Continue").click();
  expect(dialog.dataset.step).toBe("2");
  expect(dialog.querySelector("a[data-main]").getAttribute("href")).toBe("/test.dmg");
  expect(button("Rather in the terminal")).toBeTruthy();
  App.modalDialog.close(dialog);
  expect(events.pop()[0]).toBe("app_connect_exit");
  events.length = 0;
  open();
  expect(dialog.dataset.step).toBe("2");
  devices.push(machine({ online: false, awaiting: "access" }));
  await refresh();
  expect(dialog.dataset.view).toBe("computers");
  button("Kitchen Mac").click();
  expect(dialog.dataset.step).toBe("3");
  Object.assign(devices[0], { online: true, awaiting: "" });
  devices[0].providers.chatgpt = { state: "installing" };
  await refresh();
  expect(dialog.textContent).toContain("150 MB");
  expect(button("Get started")).toBeUndefined();
  devices[0].providers.chatgpt = { ...available("gpt"), account: "m…@example.org" };
  await refresh();
  await refresh();
  expect(dialog.dataset.step).toBe("4");
  for (const word of ["m…@example.org", "Kitchen Mac", "GPT", "Ready to use", "ChatGPT plan"]) expect(dialog.textContent).toContain(word);
  button("Get started").click();
  expect(App.agentChat.choosePlan.mock.calls[0][0].model_id).toBe("plan:chatgpt:gpt");
  expect(events.map(([, step]) => step)).toEqual(["opened", "plan_chosen", "computer_connected", "access_decided", "provider_ready", "setup_done"]);
});

it("retains a selected computer when a second is online and the dialog reopens", async () => {
  const { App, open, button } = await wizard([machine(), machine({ id: "two", name: "Study" })]);
  const dialog = open({ device: "two", plan: "chatgpt" });
  App.modalDialog.close(dialog);
  open();
  expect(dialog.textContent).toContain("Study");
  expect(dialog.dataset.step).toBe("4");
  button("Get started").click();
  expect(App.agentChat.choosePlan.mock.calls[0][0].device_id).toBe("two");
});

it("offers repair only when available, bound to the right computer in Settings and setup", async () => {
  const { App, open, document, refresh } = await wizard([machine({ online: false })], { settings: true });
  const dialog = open({ device: "mac" });
  expect(document.querySelector("[data-focus=doctor-mac]")).toBeNull();
  App.connectDoctor = { open: vi.fn() };
  await refresh();
  for (const host of [dialog, document.querySelector("#ownPlansSettings")]) {
    const opener = host.querySelector("[data-focus=doctor-mac]");
    opener.click();
    expect(App.connectDoctor.open).toHaveBeenLastCalledWith({ device: "mac", opener });
  }
});

it("offers device approval after a skipped browser question without requesting it automatically", async () => {
  const { App, open, button } = await wizard([machine()]);
  App.connectAccess = { of: () => ({ status: "ready", most: "own", key: { state: "unknown" } }), ready: vi.fn(), refresh: async () => true };
  open({ device: "mac" });
  expect(App.connectAccess.ready).not.toHaveBeenCalled();
  button("Allow this device").click();
  expect(App.connectAccess.ready).toHaveBeenCalledExactlyOnceWith("mac");
});

it("offers to remove one of five computers, cancels and then asks again before deleting", async () => {
  const devices = Array.from({ length: 5 }, (_, i) => machine({ id: "pc" + i, name: "Desk " + i }));
  const { App, open, calls } = await wizard(devices);
  App.confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const dialog = open({ another: true, plan: "chatgpt" });
  const remove = () => dialog.querySelector("[data-focus=disconnect-pc1]").click();
  remove();
  await new Promise(resolve => setImmediate(resolve));
  expect(calls.some(call => call.startsWith("DELETE"))).toBe(false);
  remove();
  await vi.waitFor(() => expect(calls).toContain("DELETE /agent/connect/devices/pc1"));
  expect(App.confirm).toHaveBeenCalledTimes(2);
  expect(dialog.dataset.view).toBe("invite");
});

it("keeps a failed copy selectable and replaces a reported used code immediately", async () => {
  const { App, open, w, button, calls } = await wizard([], { plans: ["chatgpt"] });
  let n = 0;
  const list = w.fetch.getMockImplementation();
  w.fetch.mockImplementation((url, init) => {
    if (url === "/agent/connect/pairings") {
      calls.push("pair");
      return Response.json({ pairing_id: "p" + (++n), commands: { mac: "command " + n } });
    }
    return list(url, init);
  });
  App.copyText = async () => false;
  const dialog = open({ terminal: true });
  await vi.waitFor(() => expect(dialog.querySelector("code").textContent).toBe("command 1"));
  button("Copy the line").click();
  await vi.waitFor(() => expect(w.getSelection().toString()).toBe("command 1"));
  button("Code already used?").click();
  await vi.waitFor(() => expect(dialog.querySelector("code").textContent).toBe("command 2"));
  expect(calls.filter(item => item === "pair")).toHaveLength(2);
});

it.each(["mac", "windows"])("explains how to choose the right build and remove the terminal installation on %s", async platform => {
  const { open, button } = await wizard([], { plans: ["chatgpt"], apps: { mac: "/test.dmg", mac_intel: "/intel.dmg", windows: "/store" } });
  const dialog = open();
  if (platform === "windows") button("Download for Windows").click();
  expect(dialog.textContent).toContain(platform === "mac" ? "About This Mac" : "ARM64");
  button("Rather in the terminal").click();
  expect(dialog.querySelector("samp").textContent).toBe(platform === "mac" ? "~/.consens/bin/consens-connect uninstall"
    : '& "$HOME/.consens/bin/consens-connect.cmd" uninstall');
  expect(dialog.textContent.includes("cmd")).toBe(platform === "windows");
});

it("asks for the chip only where Intel has a download of its own", async () => {
  const { open } = await wizard([], { plans: ["chatgpt"], apps: { mac: "/test.dmg" } });
  const dialog = open();
  expect(dialog.textContent).toContain("Download the app for Mac");
  expect(dialog.textContent).not.toContain("Intel");
});

it("waits for explicit browser approval if it is required to send a question", async () => {
  const { App, open, button, refresh } = await wizard([machine()]);
  const key = { state: "unknown" };
  App.connectAccess = { of: () => ({ status: "ready", most: "all", key }), ready: vi.fn(), refresh: async () => true,
    blocker: () => key.state === "allowed" ? null : { action: "approve" } };
  const dialog = open({ device: "mac", plan: "chatgpt" });
  expect(dialog.textContent).not.toContain("Everything is ready");
  button("Allow this device").click();
  expect(App.connectAccess.ready).toHaveBeenCalledOnce();
  key.state = "allowed";
  await refresh();
  expect(dialog.dataset.step).toBe("4");
});

it("keeps the existing ChatGPT account visible with a retry after the browser failed to open", async () => {
  const mac = machine();
  mac.providers.chatgpt.detail = "browser_failed";
  const { open, button, App, calls } = await wizard([mac]);
  const dialog = open({ plan: "chatgpt" });
  expect(dialog.textContent).toContain("The browser didn’t open");
  expect(button("Get started")).toBeUndefined();
  button("Retry").click();
  await vi.waitFor(() => expect(calls).toContain("POST /agent/connect/devices/mac/providers/chatgpt/login"));
  expect(App.agentChat.choosePlan).not.toHaveBeenCalled();
});

it("never silently adopts an existing computer after going back from the computer chooser", async () => {
  const { dialog, button } = await wizard([machine()], { hash: "#connect" });
  expect(dialog().dataset.step).toBe("1");
  dialog().querySelector("input[value=chatgpt]").click();
  button("Continue").click();
  expect(dialog().dataset.view).toBe("computers");
  button("Kitchen Mac").click();
  expect(dialog().dataset.step).toBe("4");
  dialog().querySelector(".connect-back").click();
  expect(dialog().dataset.view).toBe("computers");
});

it("keeps Cancel as legible as the question on a dark background", async () => {
  const { w, App, document, dialog } = await wizard([]);
  const style = document.createElement("style");
  style.textContent = readFileSync(new URL("../../static/css/connect.css", import.meta.url), "utf8");
  document.head.append(style);
  const pending = App.connectSetup.handOver(vi.fn());
  const cancel = dialog().querySelector('[data-focus="cancel"]');
  expect(w.getComputedStyle(cancel).color).toBe(w.getComputedStyle(dialog().querySelector("h2")).color);
  cancel.click();
  expect(await pending).toBe(false);
});

it("names the account and focuses the question before every desktop confirmation", async () => {
  const { App, dialog, document, button, w } = await wizard([]);
  const hand = vi.fn();
  const outcome = App.connectSetup.handOver(hand);
  expect(dialog().dataset.view).toBe("ask");
  expect(document.activeElement.id).toBe("connectTitle");
  expect(dialog().textContent).toContain(w.auth.currentUser.email);
  expect(hand).not.toHaveBeenCalled();
  button("Confirm account").click();
  expect(await outcome).toBe(true);
  expect(hand).toHaveBeenCalledOnce();
});

it("ends a desktop request while the confirmation remains open", async () => {
  const { App, dialog } = await wizard([]);
  const hand = vi.fn();
  const pending = App.connectSetup.handOver(hand, { until: Date.now() + 40 });
  await vi.waitFor(() => expect(dialog().dataset.view).toBe("expired"));
  expect(await pending).toBe(false);
  expect(dialog().querySelector("code")).toBeNull();
  expect(hand).not.toHaveBeenCalled();
});

it("does not fetch a desktop pairing at the computer limit before a confirmed disconnect", async () => {
  const devices = Array.from({ length: 5 }, (_, i) => machine({ id: "pc" + i, name: "Desk " + i }));
  const { App, dialog } = await wizard(devices);
  const hand = vi.fn();
  const outcome = App.connectSetup.handOver(hand);
  dialog().querySelector("[data-main]").click();
  await new Promise(resolve => setImmediate(resolve));
  expect(hand).not.toHaveBeenCalled();
  expect(dialog().dataset.view).toBe("full");
  dialog().querySelector("[data-focus=disconnect-pc1]").click();
  expect(await outcome).toBe(true);
  expect(hand).toHaveBeenCalledOnce();
});

it("continues on the paired computer after a copied line was used while the window was closed", async () => {
  const devices = [];
  const { w, App, open, button, dialog } = await wizard(devices);
  const list = w.fetch.getMockImplementation();
  let made = 0;
  App.copyText = async () => true;
  w.fetch.mockImplementation((url, init) => {
    if (url === "/agent/connect/pairings") return Response.json({ pairing_id: "p" + (++made), commands: { mac: "show" } });
    if (url === "/agent/connect/pairings/p1") return Response.json({ status: "connected", device_id: "mac" });
    return list(url, init);
  });
  open({ plan: "chatgpt", terminal: true });
  await vi.waitFor(() => expect(dialog().querySelector("code").textContent).toBe("show"));
  button("Copy the line").click();
  await new Promise(resolve => setImmediate(resolve));
  App.modalDialog.close(dialog());
  devices.push(machine());
  w.dispatchEvent(new w.Event("focus"));
  await vi.waitFor(() => expect(App.connect.devices()).toHaveLength(1));
  open();
  expect(dialog().dataset.step).toBe("4");
  expect(dialog().textContent).toContain("ChatGPT plan");
  expect(made).toBe(1);
});

it("does not mistake the only visible computer for a different one during a voluntary update", async () => {
  const mac = machine({ available_version: "1.2.0" }), second = machine({ id: "two", name: "Study" });
  const computers = [mac, second];
  const { App, button, dialog, refresh } = await wizard(computers);
  App.connectSetup.update();
  expect(dialog().dataset.view).toBe("computers");
  button("Kitchen Mac").click();
  computers.shift();
  await refresh();
  expect(dialog().dataset.view).toBe("update");
  computers.push(machine({ version: "1.2.0" }));
  await refresh();
  expect(dialog().textContent).toContain("Kitchen Mac");
  expect(dialog().textContent).not.toContain("Study");
});

it("keeps the download choice for the desktop return without persisting the pairing secret", async () => {
  const devices = [];
  const { dialog, open, App, w, refresh, button } = await wizard(devices);
  open({ plan: "chatgpt" });
  dialog().addEventListener("click", event => event.preventDefault());
  dialog().querySelector("a[data-main]").click();
  await new Promise(resolve => setImmediate(resolve));
  const pending = App.connectSetup.handOver(App.connectSetup.takeDownload);
  button("Confirm account").click();
  await pending;
  devices.push(machine());
  await refresh();
  open({ device: "mac", fresh: true });
  expect(dialog().textContent).toContain("ChatGPT plan");
  expect(w.sessionStorage.getItem("consensio.connectSetup.v1")).not.toMatch(/pairing|commands|account/);
  button("Get started").click();
  expect(App.agentChat.choosePlan.mock.calls[0][0].plan).toBe("chatgpt");
});

it("resumes a closed setup across page loads in the same tab for this account only", async () => {
  const key = "consensio.connectSetup.v1";
  const first = await wizard([]);
  first.App.modalDialog.close(first.open({ plan: "chatgpt" }));
  const saved = first.w.sessionStorage.getItem(key);
  const next = await wizard([]);
  next.w.sessionStorage.setItem(key, saved);
  expect(next.open().dataset.step).toBe("2");
  expect(JSON.parse(saved).uid).toBe("u");
  const other = await wizard([]);
  other.w.sessionStorage.setItem(key, JSON.stringify({ ...JSON.parse(saved), uid: "other" }));
  expect(other.open().dataset.step).toBe("1");
});

it("offers repair for the selected computer when its update stalls", async () => {
  const { w, App, dialog, refresh } = await wizard([machine({ available_version: "1.2.0" })]);
  App.connectDoctor = { open: vi.fn() };
  App.connectSetup.update("mac");
  const now = w.Date.now() + 121000;
  const clock = vi.spyOn(w.Date, "now").mockReturnValue(now);
  try {
    await refresh();
    dialog().querySelector("[data-focus=doctor-mac]").click();
    expect(App.connectDoctor.open).toHaveBeenCalledWith(expect.objectContaining({ device: "mac" }));
  } finally { clock.mockRestore(); }
});

it("drops a terminal code if another setup replaces the dialog before the response", async () => {
  const { w, open } = await wizard([]);
  const pending = Promise.withResolvers(), list = w.fetch.getMockImplementation();
  w.fetch.mockImplementation((url, init) => url === "/agent/connect/pairings" ? pending.promise : list(url, init));
  open({ terminal: true });
  await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledWith("/agent/connect/pairings", expect.objectContaining({ method: "POST" })));
  const dialog = open({ another: true });
  pending.resolve(Response.json({ pairing_id: "stale", commands: { mac: "unused" } }));
  await new Promise(resolve => setImmediate(resolve));
  expect(w.fetch).toHaveBeenCalledWith("/agent/connect/pairings/stale", expect.objectContaining({ method: "DELETE" }));
  expect(dialog.dataset.step).toBe("1");
});

it("clears the repair prompt for the previous OpenAI refusal during a new login", async () => {
  const mac = machine();
  mac.providers.chatgpt = { state: "error", detail: "not_eligible" };
  const { App, open, button } = await wizard([mac]);
  App.connectDoctor = { open: vi.fn() };
  const dialog = open({ plan: "chatgpt" });
  expect(dialog.querySelector("[data-focus=doctor-mac]")).toBeTruthy();
  button("Other account").click();
  expect(dialog.querySelectorAll("[data-focus=doctor-mac]").length).toBe(0);
});

it("never declares success when the account loses plan access during setup", async () => {
  const plans = ["chatgpt"];
  const { open, button, refresh } = await wizard([machine()], { plans });
  const dialog = open({ plan: "chatgpt" });
  expect(button("Get started")).toBeTruthy();
  plans.pop();
  await refresh();
  expect(dialog.textContent).not.toContain("Everything is ready");
  expect(button("Get started")).toBeUndefined();
  expect(dialog.textContent).toContain("Your own plans aren’t available for this account yet.");
});

it("immediately explains a rollback on the selected computer and clears it after a successful update", async () => {
  const update = { result: "rolled_back", rolledBackFrom: "1.2.0", rolledBackAt: Date.now() };
  const mac = machine({ available_version: "1.2.0" });
  const { App, dialog, refresh } = await wizard([mac, machine({ id: "two", update })]);
  App.connectSetup.update("mac");
  expect(dialog().dataset.view).toBe("update");
  mac.update = update;
  await refresh();
  expect(dialog().dataset.view).toBe("rollback");
  expect(dialog().textContent).toContain("Version 1.2.0 didn’t start. Version 1.1.0 is running again.");
  expect(dialog().textContent).toContain("retry automatically after a day");
  Object.assign(mac, { version: "1.2.0", update: undefined, available_version: "" });
  await refresh();
  expect(dialog().dataset.view).toBe("connected");
});

it("offers a new line when the program dies at the access question, without adopting a different computer", async () => {
  const devices = [machine({ online: false, awaiting: "access" }), machine({ id: "another" })];
  const { open, button, refresh, calls } = await wizard(devices);
  const dialog = open({ device: "mac", plan: "claude" });
  expect(dialog.dataset.view).toBe("access");
  devices.shift();
  await refresh();
  expect(dialog.dataset.view).toBe("interrupted");
  button("Get a new line").click();
  await vi.waitFor(() => expect(calls).toContain("POST /agent/connect/pairings"));
});

it.each([
  ["claude", "absent", "claude_missing"], ["claude", "signed_out", "claude_free"], ["claude", "signed_out", "claude_api"],
  ["claude", "error", "update_manual"], ["claude", "error", "update_failed"], ["claude", "signed_out", "login_expired"],
  ["chatgpt", "ready", "models_empty"], ["chatgpt", "ready", "models_unavailable"], ["claude", "ready", "network_unreachable"],
  ["chatgpt", "ready", "browser_failed"], ["chatgpt", "signed_out", "plan_permission"],
])("explains %s %s %s with the diagnostic message", async (plan, state, detail) => {
  const mac = machine();
  mac.providers[plan] = { state, detail, models: detail === "browser_failed" ? available("gpt").models : [] };
  const { App, open } = await wizard([mac]);
  expect(open({ device: mac.id, plan }).textContent).toContain(App.connectDetails[detail]);
});

it.each([["claude", "Anthropic"], ["gemini", "Google"]])("explains an unreachable %s download in setup and settings", async (plan, maker) => {
  const mac = machine({ installs: 3 });
  mac.providers[plan] = { state: "absent", detail: "provider_busy" };
  const { App, open, document } = await wizard([mac], { settings: true, plans: [plan] });
  const dialog = open({ device: mac.id, plan });
  for (const view of [dialog, document.querySelector("#ownPlansSettings")]) {
    expect(view.textContent).toContain(maker + " isn’t reachable right now.");
    expect(view.textContent).not.toContain("current work");
  }
  expect(dialog.querySelector("a.connect-link").href).toBe(App.connect.PROVIDERS[plan].setup);
  expect(App.connect.blocked(App.connect.devices()[0], plan).words).toContain(maker + " isn’t reachable right now.");
  expect(App.connectDetail(plan, "provider_busy", "signed_out")).toContain("current work");
});

it("does not keep a provider executable in the browser after the dialog closes", async () => {
  const mac = machine();
  const path = "/Users/Private/claude";
  mac.providers.claude = { state: "signed_out", path };
  const { App, open, w } = await wizard([mac]);
  const dialog = open({ plan: "claude" });
  expect(dialog.textContent).toContain(path);
  App.modalDialog.close(dialog);
  for (const storage of [w.localStorage, w.sessionStorage]) expect(JSON.stringify(storage)).not.toContain(path);
});

const setupKey = "consensio.connectSetup.v1";

it.each(["key", "retry"])("checks the requesting account before pairing after %s", async phase => {
  const { w, App, calls } = await wizard([]);
  const pending = Promise.withResolvers();
  App.connectKey = { of: async () => phase === "key" ? pending.promise : { spki: "public" }, name: () => "tab" };
  if (phase === "retry") w.fetch.mockReturnValueOnce(pending.promise);
  const started = App.connectSetup.newPairing();
  if (phase === "retry") await vi.waitFor(() => expect(w.fetch.mock.calls.at(-1)[0]).toBe("/agent/connect/pairings"));
  w.auth.currentUser = { uid: "other", getIdToken: async () => "other" };
  App.connect.setAccess("other", { claude: true });
  pending.resolve(phase === "key" ? null : Response.json({}, { status: 422 }));
  await expect(started).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).not.toContain("POST /agent/connect/pairings");
});

it("removes account-specific setup, hidden paths and download state on account change", async () => {
  const mac = machine();
  mac.providers.claude = { state: "signed_out", path: "/Users/Private/claude" };
  const { App, w, open, document } = await wizard([mac]);
  App.modalDialog.close(open({ plan: "claude" }));
  w.localStorage.setItem("consensio.connectStart.v1", JSON.stringify({ uid: "u", at: Date.now() }));
  App.connect.setAccess("", {});
  expect(document.body.textContent).not.toContain("/Users/Private/");
  expect(w.sessionStorage.getItem(setupKey)).toBeNull();
  expect(w.localStorage.getItem("consensio.connectStart.v1")).toBeNull();
});

it("restores selection before closing in every step, drops a stale line and never saves its code", async () => {
  const a = await wizard([]);
  const d = a.open();
  d.querySelector("input[value=chatgpt]").click();
  const saved = () => a.w.sessionStorage.getItem(setupKey);
  expect(JSON.parse(saved())?.scope).toBe("chatgpt");
  a.button("Continue").click();
  expect(JSON.parse(saved()).view).toBe("invite");
  a.button("Rather in the terminal").click();
  const mac = machine({ awaiting: "access" });
  const b = await wizard([mac]);
  b.w.sessionStorage.setItem(setupKey, saved());
  const dialog = b.open();
  expect(["computers", "access"]).toContain(dialog.dataset.view);
  if (b.button("Kitchen Mac")) b.button("Kitchen Mac").click();
  expect(dialog.dataset.step).toBe("3");
  expect(JSON.parse(b.w.sessionStorage.getItem(setupKey))).toMatchObject({ device: "mac", scope: "chatgpt" });
  mac.awaiting = "";
  await b.refresh();
  expect(dialog.dataset.step).toBe("4");
  const c = await wizard([mac]);
  c.w.sessionStorage.setItem(setupKey, b.w.sessionStorage.getItem(setupKey));
  expect(c.open().textContent).toContain("ChatGPT plan");
  expect(b.calls).not.toContain("POST /agent/connect/pairings");
});

it("announces the final step even if only the step number and heading change", async () => {
  const mac = machine();
  mac.providers.chatgpt = { state: "signed_out" };
  const { open, refresh } = await wizard([mac]);
  const d = open({ plan: "chatgpt" });
  mac.providers.chatgpt = available("gpt");
  await refresh();
  expect(d.querySelector("[role=status]").textContent).toMatch(/Step 4 of 4.*Everything is ready/);
});

it("says beside the line how to open the terminal it goes into, with nothing to unfold", async () => {
  const { w, open, button } = await wizard([]);
  const list = w.fetch.getMockImplementation();
  w.fetch.mockImplementation((url, init) => url.endsWith("/pairings") ? Response.json({ pairing_id: "p", commands: { mac: "line", windows: "line", linux: "line" } }) : list(url, init));
  const d = open({ plan: "chatgpt" });
  button("Rather in the terminal").click();
  await vi.waitFor(() => expect(d.querySelector("code").textContent).toBe("line"));
  const said = id => {
    d.querySelector(`[data-focus="platform-${id}"]`).click();
    const open = d.cloneNode(true);
    open.querySelectorAll("details").forEach(one => one.remove());
    return open.textContent;
  };
  expect(said("mac")).toContain("Press Command and Space, type “Terminal”, press Return.");
  expect(said("windows")).toContain("Press the Windows key, type “PowerShell”, press Enter.");
  expect(said("linux")).toContain("Open a terminal");
});

it("keeps keyboard focus on the line and labels confirmed expiry as a pairing failure", async () => {
  const { w, App, open, button, document } = await wizard([]);
  const events = [];
  App.trackAppEvent = (name, data) => events.push(data);
  const list = w.fetch.getMockImplementation();
  w.fetch.mockImplementation((url, init) => url.endsWith("/pairings") ? Response.json({ pairing_id: "p", commands: { mac: "secret" } }) :
    url.endsWith("/pairings/p") ? Response.json({ status: "expired" }) : list(url, init));
  const d = open({ plan: "chatgpt" });
  button("Rather in the terminal").focus();
  button("Rather in the terminal").click();
  await vi.waitFor(() => expect(d.querySelector("code").textContent).toBe("secret"));
  expect(document.activeElement).toBe(button("Copy the line"));
  expect(w.sessionStorage.getItem(setupKey)).not.toContain("secret");
  d.querySelector("code").dispatchEvent(new w.Event("copy"));
  w.dispatchEvent(new w.Event("focus"));
  await vi.waitFor(() => expect(d.textContent).toContain("no longer valid"));
  expect(document.activeElement).toBe(button("Get a new line"));
  expect(d.querySelector("[role=status]").textContent).toContain("no longer valid");
  App.modalDialog.close(d);
  expect(events.at(-1)).toMatchObject({ step: "line", error: "pairing" });
});

it("returns from the Claude instructions to both plans and lets diagnostics select a usable alternative", async () => {
  const mac = machine({ installs: 3 });
  mac.providers.claude = { state: "signed_out" };
  const { open, App, button } = await wizard([mac]);
  const d = open({ scope: "both", device: "mac" });
  button("Sign in").click();
  expect(d.dataset.view).toBe("claude");
  expect(button("Use ChatGPT")).toBeTruthy();
  expect(d.querySelector(".connect-back").hidden).toBe(false);
  d.querySelector(".connect-back").click();
  expect(d.dataset.view).toBe("connected");
  expect(App.connectSetup.usePlan("chatgpt")).toBe(true);
  expect(d.dataset.step).toBe("4");
  expect(App.agentChat.choosePlan).not.toHaveBeenCalled();
  App.modalDialog.close(d);
  expect(App.connectSetup.usePlan("chatgpt")).toBe(false);
});

it.each(["install", "update"])("signs only the selected %s and asks again after the installation changes", async action => {
  const mac = machine({ installs: 3 });
  const target = "a".repeat(32);
  mac.providers.claude = action === "install" ? { state: "absent" } : { state: "error", detail: "update_required", target };
  const { App, open, w, button } = await wizard([mac]);
  const sent = [];
  App.connectKey = { sent: async ({body, sign, line}) => {
    sent.push({body, sign, line});
    mac.providers.claude = action === "install" ? { state: "error", detail: "update_required" } : { state: "absent" };
    throw Object.assign(new Error(), {code:"program_changed", status:409});
  }};
  const d = open({plan:"claude"});
  expect(d.textContent).not.toContain("for your user account only");
  button(action === "install" ? "Install" : "Update").click();
  await vi.waitFor(() => expect(sent).toEqual([{ body: action === "install" ? {action} : {action, target}, sign: true, line: "POST /providers/claude/install" }]));
  await vi.waitFor(() => expect(button(action === "install" ? "Update" : "Install")).toBeTruthy());
  expect(d.textContent).toContain("changed");
  expect(w.fetch.mock.calls.filter(([url]) => url.includes("/install"))).toHaveLength(0);
});

it.each(["1.0.0", "1.1.0", "1.2.0"])("only offers a real Connect upgrade before a legacy account switch (%s)", async version => {
  const mac = machine({ installs: 2, available_version: version });
  const { App, calls, document } = await wizard([mac], { settings: true });
  const upgrade = version === "1.2.0";
  expect(document.body.textContent).toContain(upgrade ? "Update Connect" : "sign out of ChatGPT first");
  await App.connectSetup.switchAccount("mac");
  expect(calls.some(s => s.includes("/login"))).toBe(false);
  expect(document.body.textContent).not.toContain("Use another account");
  mac.providers.claude = { state: "error", detail: "update_required" };
  await App.connect.load({force:true});
  App.connectSetup.open({plan:"claude"});
  expect(document.getElementById("connectDialog").textContent).toContain(upgrade ? "Update Connect" : "where you installed it");
});

it("retains a stale list without presenting it as an account failure, then clears the warning", async () => {
  const mac = machine({ installs: 3 });
  const { App, document, open, refresh } = await wizard([mac], { settings: true });
  const dialog = open({ plan: "chatgpt" });
  const notice = App.connectDetail("chatgpt", "models_stale");
  for (const stale of [true, false]) {
    Object.assign(mac.providers.chatgpt, { models_stale: stale, detail: stale ? "models_unavailable" : "" });
    await refresh();
    for (const view of [dialog, document.querySelector("#ownPlansSettings")]) expect(view.textContent.includes(notice)).toBe(stale);
    expect(dialog.textContent).not.toMatch(/Other account|couldn’t send/);
    expect(dialog.dataset.step).toBe("4");
  }
});

it.each(["canceled", "rejected", "failed"])("reports a %s switch beside the retained account in both places", async result => {
  const mac = machine({ installs: 3 });
  mac.providers.chatgpt.account = "m…@example.org";
  const { App, dialog, button, document, refresh } = await wizard([mac], { settings: true });
  await App.connectSetup.switchAccount("mac");
  mac.providers.chatgpt.state = "signing_in";
  await refresh();
  mac.providers.chatgpt.state = "ready";
  await refresh();
  Object.assign(App.connect.devices()[0].providers.chatgpt, { attempt: {result, detail: result === "failed" ? "browser_failed" : "", at: Date.now()} });
  App.connect.changed();
  expect(dialog().textContent).not.toMatch(/Everything is ready|Get started/);
  expect(dialog().textContent).toContain("still logged in as m…@example.org");
  expect(document.querySelector("#ownPlansSettings").textContent).toContain("still logged in as m…@example.org");
  expect(button("Retry")).toBeTruthy();
  button("Keep using this account").click();
  expect(dialog().dataset.step).toBe("4");
});

it("prevents a switch during ChatGPT work and immediately redraws Settings on success", async () => {
  const mac = machine({ installs: 3 });
  const { App, document, calls, refresh } = await wizard([mac], {settings:true});
  const provider = App.connect.devices()[0].providers.chatgpt;
  provider.busy = true;
  App.connect.changed();
  await App.connectSetup.switchAccount("mac");
  expect(calls.some(s => s.includes("/login"))).toBe(false);
  expect(document.querySelector("#ownPlansSettings").textContent).toContain("ChatGPT is still working");
  provider.busy = false;
  await App.connectSetup.switchAccount("mac");
  mac.providers.chatgpt.state = "signing_in";
  await refresh();
  Object.assign(mac.providers.chatgpt, {state:"ready", account:"next"});
  await refresh();
  expect(document.querySelector("#ownPlansSettings").textContent).not.toContain("Waiting for your sign-in");
});

it("closes Settings, focuses the chat and never starts with a stale offline computer", async () => {
  const mac = machine();
  const { document, App, open, button, w } = await wizard([mac]);
  document.body.innerHTML = '<dialog id="systemPromptModal"></dialog><textarea id="questionInput"></textarea>';
  const settings = document.querySelector("dialog");
  App.modalDialog.open(settings);
  const d = open({ plan: "chatgpt" });
  await new Promise(resolve => setImmediate(resolve));
  const original = w.Date.now();
  const clock = vi.spyOn(w.Date, "now").mockReturnValue(original + 10000);
  try {
    mac.online = false;
    button("Get started").click();
    await vi.waitFor(() => expect(d.dataset.view).toBe("away"));
    expect(App.agentChat.choosePlan).not.toHaveBeenCalled();
    mac.online = true;
    await App.connect.load({force:true});
    button("Get started").click();
    expect(settings.open).toBe(false);
    expect(document.activeElement.id).toBe("questionInput");
  } finally { clock.mockRestore(); }
});

it("starts the reported Windows Claude npm entry with Node and never reinstalls a broken copy", async () => {
  const pc = machine({platform:"windows", installs:3});
  const path = "C:/Developer's/@anthropic-ai/claude-code/cli.js";
  pc.providers.claude = {state:"signed_out", path};
  const { open, button, refresh, App } = await wizard([pc]);
  const d = open({plan:"claude"});
  expect(d.querySelector("code").textContent).toBe("& node 'C:/Developer''s/@anthropic-ai/claude-code/cli.js' auth login");
  App.connectDetail = (plan, key) => key === "claude_broken" ? "Repair Claude Code" : "";
  pc.providers.claude = {state:"absent", detail:"claude_broken"};
  await refresh();
  expect(button("Install")).toBeUndefined();
  expect(d.textContent).toContain("Repair Claude Code");
});

it("waits for the account wish before opening a direct setup link on a computer", async () => {
  const { App, w, dialog } = await wizard([]);
  const loaded = Promise.withResolvers();
  let wish;
  App.userSettings.ready = () => loaded.promise;
  App.planOffer = { wish: () => wish, opened: vi.fn() };
  w.history.replaceState(null, "", "/app#connect");
  App.connectSetup.openFromAddress();
  expect(dialog()?.open).not.toBe(true);
  wish = {scope:"both", opened:false};
  loaded.resolve(true);
  await vi.waitFor(() => expect(dialog()?.dataset.view).toBe("invite"));
  expect(dialog().textContent).toContain("Connect your computer");
});

it("does not mistake an unconfirmed download or offline machine for a connected computer", async () => {
  const { open, App } = await wizard([machine({online:false})]);
  const events = [];
  App.trackAppEvent = (name, data) => events.push(data.step);
  open({plan:"chatgpt"});
  expect(events).not.toContain("computer_connected");
});

it("requires a deliberate click before generating an update line", async () => {
  const { App, dialog, calls, button } = await wizard([machine({update_required:true})], {apps:{}});
  App.connectSetup.update();
  expect(dialog().dataset.view).toBe("update");
  expect(calls).not.toContain("POST /agent/connect/pairings");
  button("Get a new line").click();
  await vi.waitFor(() => expect(calls).toContain("POST /agent/connect/pairings"));
});

it("keeps status failures visible instead of committing the selected model", async () => {
  const { open, App, w, button } = await wizard([machine()]);
  const d = open({plan:"chatgpt"});
  await new Promise(resolve => setImmediate(resolve));
  const clock = vi.spyOn(w.Date, "now").mockReturnValue(w.Date.now() + 10000);
  try {
    w.fetch.mockRejectedValueOnce(new Error("offline"));
    button("Get started").click();
    await vi.waitFor(() => expect(d.textContent).toContain("connection couldn’t be checked"));
    expect(d.textContent).not.toMatch(/Everything is ready|Ready to use|Get started/);
    expect(d.querySelector("[role=status]").textContent).toContain("Check the connection");
    expect(d.ownerDocument.activeElement).toBe(button("Check again"));
    button("Check again").click();
    await vi.waitFor(() => expect(button("Get started")).toBeTruthy());
    expect(d.open).toBe(true);
    expect(App.agentChat.choosePlan).not.toHaveBeenCalled();
  } finally { clock.mockRestore(); }
});

it.each(["cancel", "failed"])("counts a direct desktop request ending with %s once", async outcome => {
  const { App, dialog } = await wizard([]);
  const events = [];
  App.trackAppEvent = (name, data) => events.push([name, data]);
  const pending = App.connectSetup.handOver(async () => { throw new Error("offline"); });
  if (outcome === "failed") {
    dialog().querySelector("[data-main]").click();
    await vi.waitFor(() => expect(dialog().textContent).toContain("We couldn’t establish the connection."));
  }
  App.modalDialog.close(dialog());
  await pending;
  expect(events.map(([event]) => event)).toEqual(["app_connect_opened", "app_connect_exit"]);
  expect(events[1][1]).toMatchObject({ step: "opened", error: outcome === "failed" ? "pairing" : "unknown" });
});

it("clears even an unconfirmed selection when a fresh link replaces step one", async () => {
  const { open, button, App, w, calls } = await wizard([]);
  const d = open();
  d.querySelector("input[value=claude]").click();
  w.history.replaceState(null, "", "/app#connect");
  await App.connectSetup.openFromAddress();
  expect(d.querySelector("input:checked")?.value).toBeUndefined();
  expect(button("Continue").disabled).toBe(true);
  expect(calls).not.toContain("POST /agent/connect/pairings");
});

it("asks about a computer that appeared after opening the invitation", async () => {
  const devices = [];
  const { open, button, refresh } = await wizard(devices);
  const d = open({ plan: "chatgpt" });
  devices.push(machine());
  await refresh();
  expect(d.dataset.view).toBe("computers");
  button("Connect this Mac").click();
  expect(d.dataset.view).toBe("invite");
  devices.push(machine({id: "pc", name: "Study"}));
  await refresh();
  expect(d.dataset.view).toBe("computers");
});

it("checks a switch lost in transit after reload, only on that computer and until confirmed", async () => {
  const mac = machine({ installs: 3 });
  mac.providers.chatgpt.account = "saved…@example.org";
  const devices = [mac, machine({ id: "pc" })];
  const a = await wizard(devices);
  const fetch = a.w.fetch.getMockImplementation();
  a.w.fetch.mockImplementation((url, init) => url.endsWith("/login") ? Promise.reject(new TypeError()) : fetch(url, init));
  await a.App.connectSetup.switchAccount("mac");
  await vi.waitFor(() => expect(a.dialog().dataset.view).toBe("switchFailed"));
  const saved = { ...a.w.sessionStorage };
  expect(JSON.stringify(saved)).not.toMatch(/saved…|@|code|commands/);
  const b = await wizard(devices);
  Object.assign(b.w.sessionStorage, saved);
  expect(b.open().dataset.view).toBe("switchFailed");
  expect(b.open({ device: "pc", plan: "chatgpt" }).dataset.step).toBe("4");
  expect(b.open({ device: "mac", plan: "chatgpt" }).dataset.view).toBe("switchFailed");
  b.button("Keep using this account").click();
  expect(b.dialog().dataset.step).toBe("4");
  const c = await wizard(devices);
  Object.assign(c.w.sessionStorage, { ...b.w.sessionStorage });
  expect(c.open().dataset.step).toBe("4");
});

it("requires a second confirmation when only the subscription changed", async () => {
  const mac = machine();
  mac.providers.chatgpt.subscription = "a".repeat(24);
  const { open, App, w, button } = await wizard([mac]);
  const d = open({ plan: "chatgpt" });
  await new Promise(resolve => setImmediate(resolve));
  mac.providers.chatgpt.subscription = "b".repeat(24);
  const clock = vi.spyOn(w.Date, "now").mockReturnValue(w.Date.now() + 10000);
  try {
    button("Get started").click();
    await new Promise(resolve => setImmediate(resolve));
    expect(App.agentChat.choosePlan).not.toHaveBeenCalled();
    expect(d.textContent).toContain("plan has changed");
    button("Get started").click();
    expect(App.agentChat.choosePlan).toHaveBeenCalledTimes(1);
  } finally { clock.mockRestore(); }
});

it.each(["close", "pagehide"])("keeps a desktop download open across %s until the second tab finishes", async action => {
  const a = await wizard([]), events = [];
  a.App.trackAppEvent = (name, data) => events.push(name);
  const d = a.open({ plan: "chatgpt" });
  d.addEventListener("click", event => event.preventDefault());
  d.querySelector("a[data-main]").click();
  await vi.waitFor(() => expect(d.dataset.view).toBe("wait"));
  if (action === "close") a.App.modalDialog.close(d);
  a.w.dispatchEvent(new a.w.PageTransitionEvent("pagehide"));
  const b = await wizard([machine()]);
  b.App.trackAppEvent = a.App.trackAppEvent;
  Object.assign(b.w.localStorage, { ...a.w.localStorage });
  b.App.connectSetup.takeDownload();
  b.open({device: "mac", fresh: true});
  b.button("Get started").click();
  expect(events.filter(name => name === "app_connect_setup_done")).toHaveLength(1);
  expect(events.filter(name => name === "app_connect_opened")).toHaveLength(1);
  expect(events).not.toContain("app_connect_exit");
});

it("clears a pending switch for a newly reported workspace and never restores it for a different owner", async () => {
  const mac = machine({ installs: 3 });
  mac.providers.chatgpt.subscription = "a".repeat(24);
  const a = await wizard([mac]);
  await a.App.connectSetup.switchAccount("mac");
  const key = "consensio.connectSwitch.v1";
  const saved = JSON.parse(a.w.sessionStorage.getItem(key));
  expect(saved.uid).toBe("u");
  const b = await wizard([mac]);
  b.w.sessionStorage.setItem(key, JSON.stringify({ ...saved, uid: "other" }));
  expect(b.open({ plan: "chatgpt" }).dataset.step).toBe("4");
  mac.providers.chatgpt.subscription = "b".repeat(24);
  const c = await wizard([mac]);
  c.w.sessionStorage.setItem(key, JSON.stringify(saved));
  expect(c.open({ plan: "chatgpt" }).dataset.step).toBe("4");
  expect(c.w.sessionStorage.getItem(key)).toBeNull();
  a.App.connect.setAccess("", {});
  expect(a.w.sessionStorage.getItem(key)).toBeNull();
});

it("resuming the waiting view after a reload still leaves the handover to the app", async () => {
  const a = await wizard([]);
  const d = a.open({ plan: "chatgpt" });
  d.addEventListener("click", event => event.preventDefault());
  d.querySelector("a[data-main]").click();
  await vi.waitFor(() => expect(d.dataset.view).toBe("wait"));
  const b = await wizard([]), events = [];
  b.App.trackAppEvent = name => events.push(name);
  Object.assign(b.w.localStorage, { ...a.w.localStorage });
  Object.assign(b.w.sessionStorage, { ...a.w.sessionStorage });
  b.App.modalDialog.close(b.open());
  b.w.dispatchEvent(new b.w.PageTransitionEvent("pagehide"));
  expect(events).toEqual([]);
});

it.each(["", "a".repeat(24)])("recognizes a completed sign-in across reload with an earlier subscription of %s", async subscription => {
  const mac = machine({ installs: 3 });
  const provider = mac.providers.chatgpt;
  Object.assign(provider, { subscription, sign_in: subscription && "1".repeat(24) });
  const a = await wizard([mac]);
  await a.App.connectSetup.switchAccount("mac");
  const saved = { ...a.w.sessionStorage };
  expect(saved["consensio.connectSwitch.v1"]).toBeTruthy();
  Object.assign(provider, { subscription: "a".repeat(24), sign_in: "2".repeat(24) });
  const b = await wizard([mac]);
  Object.assign(b.w.sessionStorage, saved);
  expect(b.open({ plan: "chatgpt" }).dataset.step).toBe("4");
  expect(b.w.sessionStorage.getItem("consensio.connectSwitch.v1")).toBeNull();
});

it("remembers which failed attempt the user accepted across a reload, without hiding the next one", async () => {
  const mac = machine({ installs: 3 });
  const a = await wizard([mac]);
  await a.App.connectSetup.switchAccount("mac");
  mac.providers.chatgpt.attempt = { result: "rejected", detail: "not_eligible", at: Date.now() };
  await a.refresh();
  expect(a.dialog().dataset.view).toBe("switchFailed");
  a.button("Keep using this account").click();
  const b = await wizard([mac]);
  Object.assign(b.w.sessionStorage, { ...a.w.sessionStorage });
  expect(b.open({ plan: "chatgpt" }).dataset.step).toBe("4");
  mac.providers.chatgpt.attempt.at++;
  await b.refresh();
  expect(b.dialog().dataset.view).toBe("switchFailed");
});

it("starts after an upgrade drops the old email-based tag of the unchanged ChatGPT registration", async () => {
  const mac = machine({ installs: 2 });
  mac.providers.chatgpt.subscription = "a".repeat(24);
  const { open, App, w, button } = await wizard([mac]);
  open({ plan: "chatgpt" });
  await new Promise(resolve => setImmediate(resolve));
  mac.installs = 3;
  delete mac.providers.chatgpt.subscription;
  const clock = vi.spyOn(w.Date, "now").mockReturnValue(w.Date.now() + 10000);
  try {
    button("Get started").click();
    await new Promise(resolve => setImmediate(resolve));
    expect(App.agentChat.choosePlan).toHaveBeenCalledTimes(1);
  } finally { clock.mockRestore(); }
});

it("distinguishes missing ChatGPT usage from a new refusal after an old window expired", async () => {
  const mac = machine();
  mac.providers.chatgpt.usage = [{ window: "five_hour", used: 1, resets_at: new Date(Date.now() - 60000).toISOString() }];
  const { open, button, refresh } = await wizard([mac]);
  const dialog = open({ plan: "chatgpt" });
  expect(dialog.dataset.step).toBe("4");
  expect(dialog.textContent).toContain("Usage unknown");
  Object.assign(mac.providers.chatgpt, { state: "limited", detail: "limit_reached" });
  await refresh();
  expect(dialog.textContent).toContain("Used up for now.");
  expect(dialog.textContent).not.toMatch(/Usage unknown|Everything is ready|Get started/);
  expect(button("Get started")).toBeUndefined();
});

it("shows the active local question and a fresh line after closing it", async () => {
  const { w, open, button } = await wizard([]);
  const list = w.fetch.getMockImplementation();
  let state = { status: "waiting", step: "window" };
  w.fetch.mockImplementation((url, init) => url.endsWith("/pairings") ? Response.json({ pairing_id: "p", commands: { mac: "secret" }, number: "4186 0927" }) :
    url.endsWith("/pairings/p") ? Response.json(state) : list(url, init));
  const d = open({ terminal: true });
  await vi.waitFor(() => expect(d.querySelector("code")?.textContent).toBe("secret"));
  for (const [step, words] of [["answers", /answer is still in progress.*stop it/i], ["busy", /still working.*running projects.*simulator/], ["updating", /Updating consens/], ["checking", /Checking the connection/], ["window", /window on your Mac/], ["number", /in Terminal/], ["access_window", /Choose access/], ["all_terminal", /full access/]]) {
    state = { status: "waiting", step };
    w.dispatchEvent(new w.Event("focus"));
    await vi.waitFor(() => expect(d.textContent).toMatch(words));
    expect(d.textContent.includes("4186 0927")).toBe(["window", "number"].includes(step));
    expect(button("Copy the line")).toBeUndefined();
  }
  state = { status: "expired", reason: "cancelled" };
  w.dispatchEvent(new w.Event("focus"));
  await vi.waitFor(() => expect(d.textContent).toContain("Connection cancelled"));
  expect(button("Get a new line")).toBeTruthy();
});

it("a second installation can continue with the existing computer without approving a browser", async () => {
  const { w, open, button } = await wizard([machine()]);
  const list = w.fetch.getMockImplementation();
  w.fetch.mockImplementation((url, init) => url.endsWith("/pairings") ? Response.json({ pairing_id: "p", commands: { mac: "secret" } }) :
    url.endsWith("/pairings/p") ? Response.json({ status: "expired", reason: "kept" }) : list(url, init));
  const d = open({ terminal: true, another: true });
  await vi.waitFor(() => expect(d.querySelector("code")?.textContent).toBe("secret"));
  w.dispatchEvent(new w.Event("focus"));
  await vi.waitFor(() => expect(d.textContent).toContain("Already connected"));
  button("Choose a connected computer").click();
  expect(d.textContent).toContain("Kitchen Mac");
});

it("a different tab can inspect an open switch without losing or changing the active registration", async () => {
  const mac = machine({ installs: 4 });
  Object.assign(mac.providers.chatgpt, { pending: "1".repeat(32), account: "active", sign_in: "f".repeat(24) });
  const { open, button, App, w, refresh, calls, dialog } = await wizard([mac]);
  const options = { plan: "chatgpt", device: "mac" };
  expect(open(options).textContent).toContain("active");
  expect(App.connect.firstReady(["chatgpt"], "mac")?.model_id).toBe("plan:chatgpt:gpt");
  App.modalDialog.close(dialog());
  await refresh();
  expect(calls.filter(s => s.includes("/login"))).toEqual([]);
  open(options);
  mac.providers.chatgpt.busy = true;
  await refresh();
  expect(button("Open again").disabled).toBe(true);
  expect(button("Cancel switch").disabled).toBe(false);
  delete mac.providers.chatgpt.pending;
  mac.providers.chatgpt.attempt = { result: "rejected", detail: "provider_busy", at: Date.now() };
  await refresh();
  expect(dialog().dataset.view).toBe("switchFailed");
  expect(button("Retry").disabled).toBe(true);
  button("Keep using this account").click();
  expect(dialog().dataset.step).toBe("4");
  expect(dialog().textContent).toContain("active");
  expect(w.fetch.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
});

it("says what a check found when the plan is still no good, and says nothing stale once it is another reason", async () => {
  const mac = machine({ installs: 4, name: "Studio" });
  mac.providers.claude = { state: "signed_out", detail: "claude_free" };
  const { open, button, w, dialog } = await wizard([mac]);
  const request = w.fetch;
  w.fetch = (url, init) => (url.endsWith("/providers/claude/check") ? Promise.resolve(Response.json({ state: "signed_out" })) : request(url, init));
  open({ plan: "claude", device: "mac" });
  const result = () => dialog().querySelector(".connect-end [role=status]:not([hidden])")?.textContent || "";
  expect(result()).toBe("");
  button("Check again").click();
  await vi.waitFor(() => expect(result()).toContain("Just checked on Studio. Nothing has changed."));
  mac.providers.claude = { state: "signed_out", detail: "claude_plan_unknown" };
  button("Check again").click();
  await vi.waitFor(() => expect(dialog().textContent).toContain("can’t confirm a paid Claude plan"));
  await vi.waitFor(() => expect(button("Check again")?.disabled).toBe(false));
  expect(result()).not.toContain("Nothing has changed");
});

it("a failed check is not a Claude sign-out and a late reply cannot reach another dialog", async () => {
  const mac = machine({ installs: 4 });
  mac.providers.claude = { state: "signed_out", detail: "signed_out" };
  const { open, button, App, w, dialog } = await wizard([mac]);
  const request = w.fetch;
  const waiting = Promise.withResolvers();
  let first = true;
  w.fetch = (url, init) => {
    if (!url.endsWith("/providers/claude/check")) return request(url, init);
    if (!first) return waiting.promise;
    first = false;
    return Promise.reject(new Error("offline"));
  };
  open({ plan: "claude", device: "mac" });
  button("Check again").click();
  await vi.waitFor(() => expect(dialog().textContent).toContain("couldn’t be checked"));
  expect(dialog().textContent).not.toContain("Claude isn’t signed in");
  button("Check again").click();
  App.modalDialog.close(dialog());
  open({ plan: "chatgpt", device: "mac" });
  waiting.resolve(Response.json({ state: "signed_out" }));
  await new Promise(resolve => setImmediate(resolve));
  expect(dialog().textContent).not.toMatch(/keychain|Claude isn’t signed in/);
});

it("keeps the desktop question and the account through a retry, with separate progress", async () => {
  const { App, dialog } = await wizard([]);
  const first = Promise.withResolvers();
  const hand = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(true);
  const pending = App.connectSetup.handOver(hand);
  const press = () => dialog().querySelector("[data-main]").click();
  expect(dialog().textContent).toContain("Continue in the consens app?");
  press();
  await vi.waitFor(() => expect(dialog().textContent).toContain("Preparing the connection…"));
  first.reject(new Error("offline"));
  await vi.waitFor(() => expect(dialog().querySelector(".is-error")?.textContent).toBe("We couldn’t establish the connection."));
  expect(dialog().textContent).toContain("Continue only if you opened the app yourself on this computer.");
  expect(dialog().querySelector("[data-main]").textContent).toBe("Try again");
  press();
  expect(await pending).toBe(true);
});

it.each([
  [{ code: "too_many_computers" }, "Five computers", "Open Connections"],
  [{ status: 429 }, "Too many attempts", ""],
  [{ status: 401 }, "Log in again", "Log in"],
  [{ code: "window" }, "couldn’t display", "Open help"],
  [{ code: "unreachable" }, "couldn’t reach", ""],
  [{ code: "update_page" }, "Refresh", "Refresh page"],
])("gives a specific next step in desktop setup (%j)", async (failure, message, action) => {
  const { App, dialog } = await wizard([], { help: true });
  const pending = App.connectSetup.handOver(async () => { throw failure; });
  dialog().querySelector("[data-main]").click();
  await vi.waitFor(() => expect(dialog().textContent).toContain(message));
  expect(dialog().querySelector("[data-main]")?.textContent || "").toBe(action);
  App.modalDialog.close(dialog());
  await pending;
});

it("gives a next step when the window is unavailable and this account has no guide", async () => {
  const { App, dialog } = await wizard([]);
  App.connectSetup.returnIssue({ code: "window" });
  expect(dialog().textContent).toContain("latest version");
  expect(dialog().querySelector("[data-main]")?.textContent || "").toBe("");
});

it.each([
  ["deferred", "Try switching accounts again later", "Close"],
  ["update", "An older version", "Show update instructions"],
  ["stopped", "isn’t running", "consens-connect repair"],
  ["repair_failed", "allowed to start automatically", "Check startup settings"],
])("explains the next step for %s", async (reason, words, action) => {
  const { w, open, button } = await wizard([]);
  const list = w.fetch.getMockImplementation();
  w.fetch.mockImplementation((url, init) => url.endsWith("/pairings") ? Response.json({ pairing_id: "p", commands: { mac: "secret" } }) :
    url.endsWith("/pairings/p") ? Response.json({ status: "expired", reason }) : list(url, init));
  const d = open({ terminal: true });
  await vi.waitFor(() => expect(d.querySelector("code")?.textContent).toBe("secret"));
  w.dispatchEvent(new w.Event("focus"));
  await vi.waitFor(() => expect(d.textContent).toContain(words));
  expect(d.textContent).toContain(action);
  expect(button("Get a new line")).toBeUndefined();
  if (reason === "deferred") {
    expect(d.textContent).not.toMatch(/restart|instructions/i);
    button("Close").click();
    expect(d.open).toBe(false);
  }
});

it.each([["answers", /answer.*stop it/], ["busy", /running projects/], ["updating", /updating/]])("explains a line that ran out while waiting: %s", async (step, words) => {
  const { w, open, button } = await wizard([]);
  const list = w.fetch.getMockImplementation();
  let state = { status: "waiting", step };
  w.fetch.mockImplementation((url, init) => url.endsWith("/pairings") ? Response.json({ pairing_id: "p", commands: { mac: "secret" } }) :
    url.endsWith("/pairings/p") ? Response.json(state) : list(url, init));
  const d = open({ terminal: true });
  await vi.waitFor(() => expect(d.querySelector("code")?.textContent).toBe("secret"));
  w.dispatchEvent(new w.Event("focus"));
  await vi.waitFor(() => expect(d.querySelector("code")).toBeNull());
  state = { status: "expired" };
  w.dispatchEvent(new w.Event("focus"));
  await vi.waitFor(() => expect(d.textContent).toContain("Time ran out"));
  expect(d.textContent).toMatch(words);
  expect(button("Get a new line")).toBeTruthy();
});

it("only a click in the current dialog can start Claude Code, with no path or arguments", async () => {
  const mac = machine({ installs: 5 });
  mac.providers.claude = { state: "signed_out", detail: "signed_out", path: "/not/from/the/page" };
  const { App, open, button, dialog } = await wizard([mac]);
  const approve = Promise.withResolvers();
  App.connectAccess = { ready: () => approve.promise, of: () => null, refresh: async () => {} };
  const sent = [];
  App.connectKey = { sent: async ({ body, sign, line }) => {
    sent.push({ body, sign, line });
    return Response.json({ window: "open" });
  }};
  open({ plan: "claude" });
  expect(dialog().textContent).toContain("directly with Anthropic");
  expect(button("Sign in to Claude")).toBeTruthy();
  expect(sent).toEqual([]);
  button("Sign in to Claude").click();
  App.modalDialog.close(dialog());
  approve.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  expect(sent).toEqual([]);
  open({ plan: "claude" });
  button("Sign in to Claude").click();
  await vi.waitFor(() => expect(button("Check again")).toBeTruthy());
  expect(sent).toEqual([{ body: {}, sign: true, line: "POST /providers/claude/login" }]);
  expect(dialog().querySelector("code, textarea, input")).toBeNull();
  const help = dialog().querySelector("details");
  expect(help.querySelector("summary").textContent).toContain("code");
  expect(dialog().textContent).toContain("updates automatically");
  expect(help.open).toBe(false);
  help.querySelector("summary").click();
  expect(help.open).toBe(true);
  expect(help.textContent).toContain("press Enter");
});

it.each(["claude_free", "claude_api", "claude_plan_unknown"])("leaves a signed-in %s account to its owner", async detail => {
  const mac = machine({ installs: 5 });
  mac.providers.claude = { state: "signed_out", detail };
  const { open, button } = await wizard([mac]);
  const dialog = open({ plan: "claude" });
  expect(dialog.querySelector("code")).toBeNull();
  button("Use another account").click();
  expect(dialog.querySelector("code").textContent).toContain("auth login");
  expect(button("Sign in to Claude")).toBeUndefined();
});

it.each(["close", "keep"])("cancels a delayed or lost start even after the placement timeout: %s", async end => {
  const mac = machine({ installs: 4 });
  const a = await wizard([mac]);
  const seen = [], request = a.w.fetch;
  const late = Promise.withResolvers();
  a.w.fetch = (url, init) => {
    if (!url.endsWith("/login")) return request(url, init);
    const order = JSON.parse(init.body);
    seen.push(order);
    return order.action === "start" ? late.promise : Promise.resolve(Response.json({}));
  };
  await a.App.connectSetup.switchAccount("mac");
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  const now = Date.now();
  const clock = vi.spyOn(a.w.Date, "now").mockReturnValue(now + 9000);
  try {
    await a.refresh();
    if (end === "close") a.App.modalDialog.close(a.dialog());
    else (a.button("Keep using this account") || a.button("Cancel switch")).click();
    await vi.waitFor(() => expect(seen[1]).toEqual({ action: "cancel", id: seen[0].id }));
  } finally { clock.mockRestore(); late.resolve(Response.json({})); }
});

it.each([true, false])("restores cancellation even with setup loaded before devices, first sign-in %s", async first => {
  const mac = machine({ installs: 4 });
  const id = "b".repeat(32);
  if (first) mac.providers.chatgpt = { state: "signed_out" };
  const a = await wizard([mac]);
  if (first) {
    a.open({ device: "mac", plan: "chatgpt" });
    a.button("Continue with ChatGPT").click();
  } else await a.App.connectSetup.switchAccount("mac");
  const key = "consensio.connectSwitch.v1";
  const saved = JSON.parse(a.w.sessionStorage.getItem(key));
  expect(saved?.entries[0][1].id).toBeTruthy();
  saved.entries[0][1].id = id;
  mac.providers.chatgpt.pending = id;
  if (first) mac.providers.chatgpt.state = "signing_in";
  const b = await wizard([mac], { saved });
  await vi.waitFor(() => expect(b.w.fetch.mock.calls.some(([url, init]) =>
    url.endsWith("/login") && JSON.parse(init.body).id === id && JSON.parse(init.body).action === "cancel")).toBe(true));
});

it("keeps the Claude check result and help when the status redraws the dialog", async () => {
  const mac = machine({ installs: 4 });
  mac.providers.claude = { state: "signed_out", detail: "login_expired" };
  const a = await wizard([mac]);
  const request = a.w.fetch;
  a.w.fetch = (url, init) => {
    if (!url.endsWith("/check")) return request(url, init);
    mac.providers.claude.detail = "signed_out";
    return Promise.resolve(Response.json({ state: "signed_out" }));
  };
  a.open({ plan: "claude", device: "mac" });
  a.button("Check again").click();
  await vi.waitFor(() => expect(a.dialog().textContent).toContain("Claude isn’t signed in"));
  expect(a.dialog().textContent).toContain("keychain");
  mac.providers.claude.detail = "claude_plan_unknown";
  await a.refresh();
  expect(a.dialog().textContent).toContain("paid Claude plan");
  expect(a.dialog().textContent).not.toContain("Claude isn’t signed in");
});

it("keeps the account usable during the Codex download without a dead reopen button", async () => {
  const mac = machine({ installs: 4 });
  Object.assign(mac.providers.chatgpt, { pending: "1".repeat(32), downloading: true, account: "active" });
  const a = await wizard([mac]);
  const d = a.open({ plan: "chatgpt", device: "mac" });
  expect(d.textContent).toContain("Downloading Codex");
  expect(a.button("Open again")).toBeUndefined();
  mac.providers.chatgpt.downloading = false;
  await a.refresh();
  expect(a.button("Open again")).toBeTruthy();
  a.button("Keep chatting").click();
  expect(d.open).toBe(false);
  expect(a.calls.filter(s => s.includes("/login"))).toEqual([]);
});

it("ends a switch on a confirmed program restart, not a reconnect", async () => {
  const mac = machine({ installs: 4, sign_in_check: 1, instance: "a".repeat(24) });
  mac.providers.chatgpt.account = "active";
  const a = await wizard([mac]);
  await a.App.connectSetup.switchAccount("mac");
  await vi.waitFor(() => expect(a.w.fetch.mock.calls.some(([url]) => url.endsWith("/login"))).toBe(true));
  const order = a.w.fetch.mock.calls.find(([url]) => url.endsWith("/login"));
  mac.providers.chatgpt.pending = JSON.parse(order[1].body).id;
  await a.refresh();
  delete mac.providers.chatgpt.pending;
  await a.refresh();
  expect(a.button("Cancel switch")).toBeTruthy();
  mac.instance = "b".repeat(24);
  await a.refresh();
  expect(Boolean(a.button("Cancel switch"))).toBe(false);
  expect(a.dialog().textContent).toContain("active");
});

it("a duplicated session leaves its original tab in charge of the switch", async () => {
  const mac = machine({ installs: 4, sign_in_check: 1 });
  const a = await wizard([mac]);
  await a.App.connectSetup.switchAccount("mac");
  const saved = JSON.parse(a.w.sessionStorage.getItem("consensio.connectSwitch.v1"));
  mac.providers.chatgpt.pending = saved.entries[0][1].id;
  const locks = { request: vi.fn((name, options, run) => run(null)) };
  const b = await wizard([mac], { saved, locks });
  await b.refresh();
  expect(b.w.fetch.mock.calls.some(([url]) => url.endsWith("/login"))).toBe(false);
  expect(locks.request).toHaveBeenCalled();
});

it("offers sign-out for a program with cancellation but without local account checks", async () => {
  const mac = machine({ installs: 4, sign_in_check: 0 });
  const a = await wizard([mac]);
  await a.App.connectSetup.switchAccount("mac");
  await new Promise(resolve => setImmediate(resolve));
  expect(a.calls.filter(s => s.includes("/login"))).toEqual([]);
});

it("keeps the confirmed Claude account and offers one model check in a consens window", async () => {
  const mac = machine();
  Object.assign(mac.providers.claude, { models: [], detail: "claude_models_unconfirmed" });
  const { open } = await wizard([mac]);
  const dialog = open({ device: mac.id, plan: "claude" });
  expect(dialog.querySelector(".connect-app")).toBeTruthy();
  expect(dialog.querySelector(".connect-logo")).toBeNull();
  expect(dialog.querySelector("[data-focus=reload-claude]").textContent).toBe("Reload models");
  expect(dialog.querySelector("code")).toBeNull();
});

async function claudeDesktop(result = "open", ready = async () => true, said = {}) {
  const mac = machine({ installs: 5, instance: "a".repeat(24) });
  mac.providers.claude = { state: "signed_out", detail: "signed_out", ...said };
  const page = await wizard([mac]);
  page.App.connectAccess = { ready, of: () => null, refresh: async () => {} };
  const sent = vi.fn(async () => Response.json(typeof result === "string" ? { window: result } : result));
  page.App.connectKey = { sent };
  const dialog = page.open({ plan: "claude", device: "mac" });
  const primary = () => [...dialog.querySelectorAll("button[data-main]")].map(b => b.textContent);
  return { ...page, dialog, sent, primary, mac };
}

it("lets the person retry after leaving the computer during browser approval", async () => {
  const wait = Promise.withResolvers();
  const a = await claudeDesktop("open", () => wait.promise);
  a.button("Sign in to Claude").click();
  a.mac.online = false;
  await a.refresh();
  wait.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  a.mac.online = true;
  await a.refresh();
  expect(a.sent).not.toHaveBeenCalled();
  expect(a.primary()).toEqual(["Sign in to Claude"]);
  a.button("Sign in to Claude").click();
  await vi.waitFor(() => expect(a.sent).toHaveBeenCalledOnce());
});

it("only offers terminal help after asking to start Claude", async () => {
  const a = await claudeDesktop();
  expect(a.button("Check again")).toBeUndefined();
  expect(a.primary()).toEqual(["Sign in to Claude"]);
  expect(a.dialog.textContent).toContain("Kitchen Mac");
});

it.each(["open", "unavailable", "locked", "computer_busy", "unknown"])("one next step for a Claude launch reporting %s", async result => {
  const a = await claudeDesktop(result);
  a.button("Sign in to Claude").click();
  await vi.waitFor(() => expect(a.sent).toHaveBeenCalledOnce());
  const running = result === "open";
  expect(a.primary()).toEqual([running ? "Check again" : "Retry"]);
  expect(a.dialog.textContent).toContain("Kitchen Mac");
  expect(a.dialog.textContent).not.toContain("is open on");
  if (result === "locked") expect(a.dialog.textContent).toContain("Unlock");
  if (result === "computer_busy") expect(a.dialog.textContent).toContain("using");
  if (result === "unavailable") {
    const details = a.dialog.querySelector("details");
    expect(details.open).toBe(false);
    expect(details.querySelector("code").textContent).toContain("auth login");
  }
  if (running) {
    expect(a.button("Open again")).toBeUndefined();
    a.mac.providers.claude.attempt = { at: Date.now(), window: "closed" };
    await a.refresh();
    expect(a.primary()).toEqual(["Open again"]);
  }
});

// Another tab, another device or this one before a reload began it: the computer says how it stands.
it.each([["locked", "Unlock", "Retry"], ["computer_busy", "using", "Retry"], ["unavailable", "couldn’t open", "Retry"], ["open", "No tab or just a code?", "Check again"], ["closed", "wasn’t confirmed", "Open again"]])(
  "a tab that waits for a start elsewhere goes on with it once it is %s", async (window, words, next) => {
  const at = Date.now();
  const a = await claudeDesktop({ window: "opening", at });
  a.button("Sign in to Claude").click();
  await vi.waitFor(() => expect(a.dialog.textContent).toContain("Opening…"));
  // What was before is no news.
  a.mac.providers.claude.attempt = { at: at - 1, window: "closed" };
  await a.refresh();
  expect(a.dialog.textContent).toContain("Opening…");
  a.mac.providers.claude.attempt = { at, window };
  await a.refresh();
  expect(a.dialog.textContent).toContain(words);
  expect(a.primary()).toEqual([next]);
});

it("is in the running sign-in at once after a reload, and has a next step when that start fails or the program restarts", async () => {
  const at = Date.now();
  const a = await claudeDesktop("open", async () => true, { attempt: { at, window: "open" } });
  expect(a.primary()).toEqual(["Check again"]);
  expect(a.dialog.textContent).toContain("No tab or just a code?");
  a.mac.instance = "b".repeat(24);
  delete a.mac.providers.claude.attempt;
  await a.refresh();
  expect(a.primary()).toEqual(["Open again"]);
  const b = await claudeDesktop("open", async () => true, { attempt: { at, window: "opening" } });
  expect(b.dialog.textContent).toContain("Opening…");
  b.mac.providers.claude.attempt.window = "locked";
  await b.refresh();
  expect(b.dialog.textContent).toContain("Unlock");
  expect([...a.sent.mock.calls, ...b.sent.mock.calls]).toEqual([]);
  // Whoever opens the dialog later begins at the beginning.
  const c = await claudeDesktop("open", async () => true, { attempt: { at, window: "locked" } });
  expect(c.primary()).toEqual(["Sign in to Claude"]);
});

it("ends the wait for a window of a program that is no longer there", async () => {
  const a = await claudeDesktop("open");
  a.button("Sign in to Claude").click();
  await vi.waitFor(() => expect(a.primary()).toEqual(["Check again"]));
  a.mac.instance = "b".repeat(24);
  await a.refresh();
  expect(a.primary()).toEqual(["Open again"]);
});

it("offers the model check in Settings too, where the texts about a task send people", async () => {
  const mac = machine();
  Object.assign(mac.providers.claude, { models: [], detail: "claude_models_unconfirmed" });
  const { document, dialog, calls } = await wizard([mac], { settings: true });
  document.querySelector(`[data-focus="plan-${mac.id}-claude"]`).click();
  const reload = [...document.querySelectorAll("#ownPlansSettings .connect-plan-ways button")].find(el => el.textContent === "Reload models");
  const before = calls.length;
  reload.click();
  await vi.waitFor(() => expect(dialog().textContent).toContain("Still not confirmed. Try again in a moment."));
  expect(calls.length).toBeGreaterThan(before);
});

it("says what came of each model check, and after the second one how to go on", async () => {
  const mac = machine();
  Object.assign(mac.providers.claude, { models: [], detail: "claude_models_unconfirmed" });
  const { open, document } = await wizard([mac]);
  const dialog = open({ device: mac.id, plan: "claude" });
  const reload = async () => {
    dialog.querySelector("[data-focus=reload-claude]").click();
    expect(dialog.querySelector("[data-focus=reload-claude]").textContent).toBe("Checking…");
    await vi.waitFor(() => expect(dialog.querySelector("[data-focus=reload-claude]")?.textContent).not.toBe("Checking…"));
  };
  await reload();
  const result = () => dialog.querySelector(".connect-end [role=status]")?.textContent;
  expect(result()).toBe("Still not confirmed. Try again in a moment.");
  expect(dialog.querySelector("code")).toBeNull();
  await reload();
  expect(dialog.querySelector(".connect-lead").textContent).toBe("Claude Code still can’t confirm your models. Sign in to Claude once more, then reload the models.");
  expect(dialog.querySelector("code").textContent).toContain("auth login");
  expect(result()).toMatch(/^Just checked on .+\. Nothing has changed\.$/);
  expect(dialog.querySelector(".connect-view").textContent).not.toContain("false");
  expect(document.activeElement.dataset.focus).toBe("reload-claude");
  // It works again: nothing of it is left, also for the next time.
  Object.assign(mac.providers.claude, machine().providers.claude);
  await reload();
  expect(dialog.querySelector("code")).toBeNull();
});
