/**
 * What the user reads of a computer of theirs that runs short of memory
 * (static/js/connect-strain.js, docs/connect.md "Wenn der Rechner kämpft"):
 * one line that says what is and what was done, and the view behind it.
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "d".repeat(16);
const PC = "e".repeat(16);
const HEX = (number) => number.toString(16).padStart(32, "0");
const chat = (number, device = MAC) => `pc_${device}_${HEX(number)}`;
const GB = 1024 ** 3;

function boot({ devices = [{ id: MAC, platform: "macos" }], front = chat(1), key = "allowed", shown = { items: [], others: [] } } = {}) {
  const state = { devices, front, key, shown, strain: {}, tasks: {}, listeners: [], connect: null, begin: vi.fn(), stop: vi.fn(async () => {}), saved: {}, settings: vi.fn(async () => false), goEasy: vi.fn(async () => ""), toast: vi.fn(), ready: vi.fn(async () => { state.key = "allowed"; }), refresh: vi.fn(async () => {}) };
  state.ask = vi.fn(async (_device, _method, path) => (path === "/load" ? (typeof state.shown === "function" ? state.shown() : state.shown) : {}));
  const { window, document } = loadScripts(["static/js/connect-strain.js"], {
    body: `<div class="input-section"><div class="chat-input-container"></div></div>
      <div id="tasksPage" hidden><div class="tasks-head"></div></div>`,
    before(win) {
      win.App = {
        t: (words, vars = {}) => words.replace(/\{(\w+)\}/g, (_all, name) => vars[name]),
        connect: { devices: () => state.devices, systemOf: (platform) => ({ macos: "mac" })[platform] || platform, deviceName: (id) => (id === MAC ? "MacBook Pro" : "Office PC"),
          chat: (id) => { const [, device, own] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return own ? { device, chat: own } : null; },
          chatId: (device, id) => `pc_${device}_${id}`, ask: state.ask, subscribe: (listener) => { state.connect = listener; } },
        openSettings: state.settings,
        connectTasks: { strain: (device) => state.strain[device] || null, saved: (device) => state.saved[device] || null, get: (id) => state.tasks[id] || null, front: () => state.front, begin: state.begin, subscribe: (listener) => { state.listeners.push(listener); } },
        connectAccess: { of: () => ({ key: { state: state.key } }), ready: state.ready, refresh: state.refresh },
        connectProjects: { stop: state.stop },
        computerLoad: { goEasy: state.goEasy }, toast: state.toast,
        modalDialog: { bind: (_dialog, options) => { state.closed = options.onClose; }, open: (dialog) => { dialog.setAttribute("open", ""); }, close: (dialog) => { dialog.removeAttribute("open"); state.closed(); } },
      };
    },
  });
  const say = (strain, tasks) => { Object.assign(state, { strain: strain || {}, ...(tasks ? { tasks } : {}) }); state.listeners.forEach((listener) => listener({})); };
  const bar = () => { const node = document.querySelector(".input-section .computer-strain"); return node && !node.hidden ? node : null; };
  const words = () => bar()?.querySelector(".computer-strain-words").textContent || "";
  const button = (label, from = bar()) => [...from.querySelectorAll("button")].find((one) => !one.hidden && (one.getAttribute("aria-label") === label || one.textContent === label));
  return { window, document, state, say, bar, words, button };
}
const tick = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const tight = (more = {}) => ({ level: "tight", since: "a", freed: 0, ended: [], ...more });

describe("App.connectStrain, above the field", () => {
  const command = (more = {}) => ({ kind: "command", chat: HEX(1), bytes: 9 * GB, ...more });

  it("leaves a chat alone that is not concerned, however short the memory is", () => {
    const { say, bar } = boot();
    say({ [MAC]: tight({ level: "critical", freed: GB, easy: false }) });
    expect(bar()).toBeNull();
    say({ [MAC]: tight({ ended: [command({ chat: HEX(2) })] }) });
    expect(bar()).toBeNull();
    say({ [MAC]: tight() }, { [chat(1)]: { state: "running", short: "" } });
    expect(bar()).toBeNull();
  });

  it("says in a few words what of this chat was ended, and goes by itself", () => {
    const { say, words, bar, button } = boot();
    say({ [MAC]: tight({ easy: false, ended: [command(), command({ chat: HEX(2), bytes: GB })] }) });
    expect(words()).toBe("Command using 9 GB ended");
    expect(button("Details")).toBeDefined();
    expect(button("Go easy on this computer")).toBeUndefined();
    say({ [MAC]: tight({ ended: [command(), command({ kind: "project", bytes: 60 * 1024 ** 2 })] }) });
    expect(words()).toBe("Project using 60 MB stopped");
    say({});
    expect(bar()).toBeNull();
  });

  it("stays away from the start screen and from a chat that works elsewhere", () => {
    const { say, bar, document, state } = boot();
    document.body.classList.add("is-hero");
    say({ [MAC]: tight({ ended: [command()] }) });
    expect(bar()).toBeNull();
    document.body.classList.remove("is-hero");
    state.front = "f".repeat(32);
    say({ [MAC]: tight({ ended: [command()] }) });
    expect(bar()).toBeNull();
  });

  it("offers a message that waits its start, and cannot be put away meanwhile", () => {
    const { say, words, button, state } = boot();
    say({ [MAC]: tight({ freed: GB }) }, { [chat(1)]: { state: "queued", short: "memory" } });
    expect(words()).toBe("Low on memory");
    expect(button("Hide")).toBeUndefined();
    button("Start anyway").click();
    expect(state.begin.mock.calls).toEqual([[chat(1)]]);
    say({ [MAC]: tight({ freed: GB }) }, { [chat(1)]: { state: "running", short: "" } });
    expect(words()).toBe("");
    say({}, { [chat(1)]: { state: "queued", short: "folder" } });
    expect(words()).toContain("Another chat");
    expect(button("Start anyway")).toBeUndefined();
    expect(button("View tasks")).toBeDefined();
    // In line for another reason: nothing to say of memory.
    say({}, { [chat(1)]: { state: "queued", short: "" } });
    expect(words()).toBe("");
  });

  it("says of one that waits to spare the computer that it does, also where nothing is short", () => {
    const { say, words, bar, button } = boot();
    say({}, { [chat(1)]: { state: "queued", short: "easy" } });
    expect(words()).toBe("Going easy on your computer");
    expect(button("Start anyway")).toBeDefined();
    expect(bar().dataset.level).toBe("easy");
    expect([button("Details"), button("Hide"), button("Go easy on this computer")]).toEqual([undefined, undefined, undefined]);
  });

  it("can turn off the limit from a waiting chat, independently of starting just this answer", async () => {
    const { say, button, state } = boot();
    say({}, { [chat(1)]: { state: "queued", short: "easy" } });
    const off = button("Stop limiting parallel work");
    off.click();
    expect(off.disabled).toBe(true);
    await tick();
    expect(state.goEasy.mock.calls).toEqual([[MAC, false]]);
    expect(state.begin).not.toHaveBeenCalled();
    expect(state.toast).toHaveBeenCalledWith({ message: "Go easy is off on MacBook Pro." });
    say({}, { [chat(1)]: { state: "queued", short: "memory" } });
    expect(off.hidden).toBe(true);
  });

  it("stays away once hidden, until something new was ended", () => {
    const { say, bar, button } = boot();
    say({ [MAC]: tight({ ended: [command()] }) });
    button("Hide").click();
    expect(bar()).toBeNull();
    say({ [MAC]: tight({ level: "critical", freed: GB, ended: [command()] }) });
    expect(bar()).toBeNull();
    say({ [MAC]: tight({ ended: [command({ bytes: GB })] }) });
    expect(bar()).not.toBeNull();
  });
});

describe("App.connectStrain, backups that have grown", () => {
  const grow = (env, bytes, device = MAC) => { env.state.saved = bytes ? { [device]: { bytes } } : {}; env.say(); };

  it("says it in every chat on that computer, with the size, the way there and the trash", () => {
    const env = boot();
    grow(env, 12.4 * GB);
    expect(env.words()).toBe("Your backups have grown to about 12.4 GB. Delete what you no longer need, then empty the trash.");
    expect([...env.bar().querySelectorAll("button")].filter((one) => !one.hidden).map((one) => one.getAttribute("aria-label") || one.textContent)).toEqual(["Show backups", "Hide"]);
    env.button("Show backups").click();
    expect(env.state.settings).toHaveBeenCalledWith("connectionsSettingsSection");
    env.state.front = "cloud";
    env.say();
    expect(env.bar()).toBeNull();
  });

  it("is put away on the computer, for every page, and comes back only when that says so again", () => {
    const env = boot();
    env.document.getElementById("tasksPage").hidden = false;
    grow(env, 12 * GB);
    expect(env.document.querySelectorAll("#tasksPage .computer-strain:not([hidden])")).toHaveLength(1);
    env.button("Hide").click();
    expect(env.state.ask.mock.calls).toEqual([[MAC, "POST", "/recovery", { later: true }]]);
    expect(env.bar()).toBeNull();
    expect(env.document.querySelectorAll("#tasksPage .computer-strain:not([hidden])")).toHaveLength(0);
    grow(env, 0);
    grow(env, 23 * GB);
    expect(env.words()).toContain("23 GB");
  });

  it("gives way to what is urgent in this chat, and names the computer where there are several", () => {
    const env = boot({ devices: [{ id: MAC, platform: "macos" }, { id: PC, platform: "windows" }], front: chat(1, PC) });
    grow(env, 12 * GB, PC);
    expect(env.words()).toContain("The backups on Office PC have grown to about 12 GB.");
    env.say({}, { [chat(1, PC)]: { state: "queued", short: "memory" } });
    expect(env.words()).toBe("Low on memory");
    expect(env.button("Show backups")).toBeUndefined();
  });
});

describe("App.connectStrain, the page Tasks", () => {
  function listed(options) {
    const made = boot({ front: "", ...options });
    const page = made.document.getElementById("tasksPage");
    page.hidden = false;
    const all = () => [...page.querySelectorAll(".computer-strain:not([hidden])")];
    return { ...made, all, lines: () => all().map((node) => node.querySelector(".computer-strain-words").textContent), press: (label) => made.button(label, all()[0]) };
  }

  it("says what is and what consens did, and goes by itself", () => {
    const { say, lines } = listed();
    say({ [MAC]: tight({ freed: 2.13 * GB }) });
    expect(lines()).toEqual(["Your Mac is low on memory. consens freed 2.1 GB."]);
    say({ [MAC]: tight() });
    expect(lines()).toEqual(["Your Mac is low on memory."]);
    say({ [MAC]: tight({ level: "critical", freed: GB, ended: [{ kind: "command", bytes: 9 * GB }] }) });
    expect(lines()).toEqual(["Your Mac is almost out of memory. consens ended a command that used 9 GB. The answer goes on."]);
    say({ [MAC]: tight({ ended: [{ kind: "command", bytes: GB }, { kind: "project", bytes: 60 * 1024 ** 2 }] }) });
    expect(lines()).toEqual(["Your Mac is low on memory. consens stopped a project that used 60 MB."]);
    say({});
    expect(lines()).toEqual([]);
  });

  it("names a computer that is no Mac", () => {
    const { say, lines } = listed({ devices: [{ id: PC, platform: "windows" }] });
    say({ [PC]: tight({ level: "critical" }) });
    expect(lines()).toEqual(["Office PC is almost out of memory."]);
  });

  it("offers to spare the computer from now on while that is off", async () => {
    const { say, press, state } = listed();
    say({ [MAC]: tight() });
    expect(press("Go easy on this computer")).toBeUndefined();
    say({ [MAC]: tight({ easy: false }) });
    press("Go easy on this computer").click();
    await tick();
    expect(state.goEasy.mock.calls).toEqual([[MAC, true]]);
    expect(state.toast.mock.calls.at(-1)[0].message).toBe("consens is now going easy on MacBook Pro. You can turn that off under Limits.");
    say({ [MAC]: tight({ easy: true }) });
    expect(press("Go easy on this computer")).toBeUndefined();
    state.goEasy.mockResolvedValue("no");
    say({ [MAC]: tight({ easy: false }) });
    press("Go easy on this computer").click();
    await tick();
    expect(state.toast.mock.calls.at(-1)[0]).toEqual({ message: "no", tone: "error" });
  });

  it("stays away once hidden, until something new is to be said", () => {
    const { say, lines, press } = listed();
    say({ [MAC]: tight() });
    press("Hide").click();
    expect(lines()).toEqual([]);
    say({ [MAC]: tight({ freed: GB }) });
    expect(lines()).toEqual([]);
    say({ [MAC]: tight({ level: "critical" }) });
    expect(lines().length).toBe(1);
    press("Hide").click();
    say({ [MAC]: tight({ since: "b" }) });
    expect(lines().length).toBe(1);
  });

  it("stands on the page Tasks once for each computer that struggles", () => {
    const { say, document, state } = boot({ devices: [{ id: MAC, platform: "macos" }, { id: PC, platform: "windows" }], front: "" });
    const page = document.getElementById("tasksPage");
    page.hidden = false;
    const lines = () => [...page.querySelectorAll(".computer-strain:not([hidden]) .computer-strain-words")].map((node) => node.textContent);
    say({ [MAC]: tight(), [PC]: tight() });
    expect(lines()).toEqual(["MacBook Pro is low on memory.", "Office PC is low on memory."]);
    say({ [PC]: tight() });
    expect(lines()).toEqual(["Office PC is low on memory."]);
    expect(state.ask).not.toHaveBeenCalled();
  });
});

describe("App.connectStrain, the view", () => {
  const ITEMS = [
    { kind: "chat", id: HEX(1), title: "Tests", request: "r:1", bytes: 3 * GB },
    { kind: "chat", id: HEX(2), title: "", request: null, bytes: GB },
    { kind: "project", id: "p1", chat: HEX(1), title: "Shop", bytes: 2 * GB },
    { kind: "browser", bytes: GB }, { kind: "ready", bytes: 200 * 1024 ** 2 }, { kind: "program", bytes: 90 * 1024 ** 2 }, { kind: "chat", bytes: "much" },
  ];
  const OTHERS = [{ name: "Xcode", bytes: 6.4 * GB }, { name: "Safari", bytes: 2 * GB }];
  const read = (list) => [...list.children].map((row) => [row.querySelector(".strain-name").textContent, row.querySelector(".strain-size").textContent, Boolean(row.querySelector("button"))]);

  async function opened(options) {
    const made = boot(options);
    made.say({ [MAC]: tight({ ended: [{ kind: "command", chat: HEX(1), bytes: GB }] }) });
    made.button("Details").click();
    await tick();
    const dialog = made.document.getElementById("strainDialog");
    const [own, others] = [".is-own", ".is-theirs"].map((which) => dialog.querySelector(`.strain-list${which}`));
    return { ...made, dialog, own, others };
  }

  it("asks for the names of other programs with a signature, on the click and not before", async () => {
    const { state, own, others, dialog } = await opened({ shown: { items: ITEMS, others: OTHERS } });
    expect(state.ask.mock.calls).toEqual([[MAC, "POST", "/load", { others: true }, { sign: true }]]);
    expect(read(own)).toEqual([["Tests", "3 GB", true], ["Temporary chat", "1 GB", false], ["Shop", "2 GB", true], ["Browser of the AI", "1 GB", true], ["Ready for your next message", "200 MB", true], ["The consens app", "90 MB", false]]);
    expect(read(others)).toEqual([["Xcode", "6.4 GB", false], ["Safari", "2 GB", false]]);
    // What helps the most stands first, and every bar measures against the largest of all.
    expect(dialog.querySelector(".strain-lead").textContent).toBe("Your Mac is low on memory. Quitting a large program helps the most.");
    expect(others.compareDocumentPosition(own) & 4).toBe(4);
    expect([...dialog.querySelectorAll(".strain-share > i")].map((bar) => bar.style.getPropertyValue("--p"))).toEqual(["100%", "31%", "47%", "16%", "31%", "16%", "3%", "1%"]);
    // Closed, nothing of them is left on the page.
    state.closed();
    expect(dialog.textContent).not.toContain("Xcode");
  });

  it("leaves a device without an allowance with what is consens' own, and asks for one on a click", async () => {
    const { state, own, others, dialog, button } = await opened({ key: "waiting", shown: { items: ITEMS } });
    expect(state.refresh).toHaveBeenCalled();
    expect(state.ready).not.toHaveBeenCalled();
    expect(state.ask.mock.calls).toEqual([[MAC, "POST", "/load", {}, { sign: false }]]);
    expect(own.children.length).toBe(6);
    expect(others.hidden).toBe(true);
    expect(dialog.querySelector(".strain-lead").textContent).toBe("Your Mac is low on memory.");
    expect(own.compareDocumentPosition(others) & 4).toBe(4);
    state.shown = { items: ITEMS, others: OTHERS };
    button("Show other programs", dialog).click();
    await tick();
    expect(state.ready).toHaveBeenCalledWith(MAC);
    expect(others.children.length).toBe(2);
    expect(button("Show other programs", dialog)).toBeUndefined();
  });

  it("calls a program what the person calls it", async () => {
    const { others } = await opened({ shown: { items: [], others: ["launchd_sim", "node", "Photoshop.exe", "com.apple.Virtualization.VirtualMachine", "node editor"].map((name) => ({ name, bytes: GB })) } });
    expect(read(others).map(([name]) => name)).toEqual(["iOS Simulator", "Node.js", "Photoshop", "Virtual machine", "node editor"]);
  });

  it("stops each thing its own way and looks again", async () => {
    vi.useFakeTimers();
    try {
      const { state, own } = await opened({ shown: { items: ITEMS, others: [] } });
      state.ask.mockClear();
      own.children[0].querySelector("button").click();
      own.children[2].querySelector("button").click();
      own.children[3].querySelector("button").click();
      expect(state.ask.mock.calls).toEqual([[MAC, "POST", `/agent/chats/${HEX(1)}/requests/r%3A1/stop`, {}], [MAC, "POST", "/load/free", { kind: "browser" }]]);
      expect(state.stop.mock.calls).toEqual([[chat(1), "p1"]]);
      state.shown = { items: [], others: [] };
      await vi.advanceTimersByTimeAsync(1000);
      expect(own.children.length).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("says so when the computer does not answer", async () => {
    const { dialog } = await opened({ shown: () => Promise.reject(new Error("offline")) });
    expect(dialog.querySelector(".strain-state").textContent).toBe("The computer didn’t answer. Try again in a moment.");
  });
});
