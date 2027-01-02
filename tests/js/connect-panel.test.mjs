/**
 * The panel beside a chat on the user's computer (static/js/connect-panel.js,
 * docs/connect.md "Die Leiste am Chat"): only for chats that have something to
 * show there, asked for once an answer. It opens by itself only beside a chat of a project.
 */

import { describe, expect, it, vi } from "vitest";

import { expectWordSelection, pressKey } from "./helpers/composition.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "a".repeat(16);
const HEX = (number) => number.toString(16).padStart(32, "0");
const CHAT = `pc_${MAC}_${HEX(1)}`;
const settle = () => new Promise((resolve) => setTimeout(resolve));

function boot({ realHelpers = false, bar = false, project = { access: "folder", id: "1".repeat(12), name: "website" }, wide = true, calm = true, waiting = [], place = { here: true, branch: "main" } } = {}) {
  const state = { project, online: true, asked: [], listener: null, opened: [], place };
  const env = loadScripts(["static/js/app-core.js", "static/js/changed-files-gate.js", "static/js/file-diff.js", "static/js/project-changes.js", ...(realHelpers ? ["static/js/modal-dialog.js", "static/js/connect-helpers.js"] : []), ...(bar ? ["static/js/field-bar.js", "static/js/helper-bar.js"] : []), "static/js/connect-panel.js"], {
    body: '<button id="connectPanelButton" hidden></button><div id="helperBar" class="helper-bar" hidden></div><textarea id="questionInput"></textarea>',
    before(win) {
      win.matchMedia = (query) => ({ matches: query.includes("1200") ? wide : query.includes("reduced-motion") && calm, addEventListener() {} });
      win.auth = { currentUser: { uid: "one" } };
      win.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]), sideLane: vi.fn(),
        connect: { handheld: () => false, sits: (one) => Boolean(one?.online) && /^(mac|darwin)/i.test(one.platform || ""), chat: (id) => { const [, device, chat] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return chat ? { device, chat } : null; },
          chatId: (device, id) => `pc_${device}_${id}`, project: () => state.project, deviceName: () => "Mac", systemOf: () => "mac",
          devices: () => [{ id: MAC, online: state.online, platform: "darwin" }], subscribe: (listener) => { state.listener = listener; },
          ask: vi.fn(async (device, method, path, body, options) => { state.asked.push([method, path, options?.sign === true]); if (!state.place) throw new Error("not_found"); return state.place; }) },
        connectAccess: { of: () => ({ folders: [{ id: "1".repeat(12), name: "website", place: "Projekte" }], key: { state: "allowed" } }), apart: () => Boolean(state.project.copy) },
        connectSeveral: { waiting: () => waiting, follows: async (host) => { host.textContent = "its files"; } },
        connectHelpers: { read: (list) => list || [], create: () => win.document.createElement("div"), mark: () => [],
          once: (helpers) => [...new Map(helpers.map((one) => [one.id, one])).values()],
          update: (host, helpers) => { host.textContent = helpers.map((one) => one.title).join(","); }, open: (helper) => state.opened.push(helper.id) },
      };
    },
  });
  const { window, document } = env;
  const follow = (more = {}) => window.App.connectPanel.follow({ chat: CHAT, key: "k", past: () => [], turn: { id: "t1", agent_activity: [] }, running: false, ...more });
  const button = document.getElementById("connectPanelButton");
  return { window, document, state, follow, button, panel: () => document.getElementById("connectPanel"),
    words: () => [...document.querySelectorAll("#connectPanel .connect-panel-words")].map((node) => node.textContent) };
}
const helper = (number, state = "running", more = {}) => ({ id: HEX(number), title: `Helper ${number}`, state, plan: "claude", ...more });
const work = (...helpers) => ({ id: "t1", agent_activity: [{ name: "delegate", helpers }] });

describe("App.connectPanel", () => {
  it("is offered for every chat on the user's computer, and for no other", async () => {
    const { follow, button, window, words } = boot({ project: { access: "own", id: "", name: "" }, place: { here: true, branch: "" } });
    expect(button.hidden).toBe(true);
    follow();
    expect(button.hidden).toBe(false);
    await settle();
    button.click();
    expect(words()).toEqual(["Mac", "A folder of its own for this chat", "Open in Finder"]);
    window.App.connectPanel.follow({ chat: "of-consens", past: () => [], turn: work(helper(2)) });
    expect(button.hidden).toBe(true);
  });

  it("says what becomes of a copy, and where the rest of one that went is", async () => {
    const mac = { access: "folder", id: "1".repeat(12), name: "website" };
    const one = boot({ project: { ...mac, copy: true }, place: { here: true, branch: "main", clears: true } });
    one.window.App.connectAccess.apart = () => true;
    one.follow();
    await settle();
    one.button.click();
    await settle();
    expect(one.words()).toContain("Works in a copy that goes by itself once your project has everything");
    const gone = boot({ project: mac, place: { here: true, branch: "main", kept: "Shop Rest-1a2b3c4d" } });
    gone.follow();
    await settle();
    gone.button.click();
    await settle();
    expect(gone.words()).toContain("The copy was cleared away. What only it had is in consens/Shop Rest-1a2b3c4d.");
  });

  it("shows the files made in the chat, asked for only while it is open", async () => {
    const { follow, button, window, document } = boot();
    let made = ["game.html"];
    const besideFiles = vi.fn(async (host) => host.append(...made.map((name) => Object.assign(document.createElement("p"), { textContent: name }))));
    window.App.agentWorkspace = { besideFiles };
    follow({ running: true });
    follow();
    await settle();
    expect(besideFiles).not.toHaveBeenCalled();
    button.click();
    await settle();
    const section = document.querySelector(".connect-panel-made");
    expect([section.hidden, section.textContent]).toEqual([false, "Filesgame.html"]);
    follow({ running: true, key: "k2" });
    made = ["game.html", "notes.md"];
    follow({ key: "k3" });
    await settle();
    expect(section.textContent).toBe("Filesgame.htmlnotes.md");
    made = [];
    follow({ chat: `pc_${MAC}_${HEX(9)}` });
    await settle();
    expect(section.hidden).toBe(true);
  });

  it("starts with files folded and remembers opening them in the next chat", async () => {
    const { follow, button, window, document } = boot();
    window.App.agentWorkspace = { besideFiles: async (host) => host.append(document.createElement("p")) };
    follow();
    button.click();
    await settle();
    const section = document.querySelector(".connect-panel-made"), kept = () => window.localStorage.getItem("consensio.panelFiles.v1");
    expect([section.open, kept()]).toEqual([false, null]);
    section.querySelector("summary").click();
    await settle();
    expect([section.open, kept()]).toEqual([true, "open"]);
    follow({ chat: `pc_${MAC}_${HEX(9)}` });
    await settle();
    expect([section.hidden, section.open]).toEqual([false, true]);
    section.querySelector("summary").click();
    await settle();
    expect(kept()).toBeNull();
  });

  it("opens only the question named by a notification, even when helpers change places", () => {
    const { follow, state, window } = boot();
    const a = helper(2, "running", { request: "one", waiting: true, questionKey: "a".repeat(32) });
    const b = helper(3, "running", { request: "two", waiting: true, questionKey: "b".repeat(32) });
    follow({ running: true, turn: work(a) });
    window.App.connectPanel.openQuestion(CHAT, b.questionKey);
    follow({ running: true, turn: work(b, a) });
    follow({ running: true, turn: work(a, b) });
    expect(state.opened).toEqual([b.id]);
    follow({ running: true, turn: work(a, { ...b, request: "again", questionKey: "c".repeat(32) }) });
    window.App.connectPanel.openQuestion(CHAT, b.questionKey);
    window.auth.currentUser = { uid: "two" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: "two" } }));
    follow({ running: true, turn: work(b, a) });
    expect(state.opened).toEqual([b.id]);
  });

  it("opens what waits in the copy of another chat, once its computer has named the files", async () => {
    const waiting = [], other = `pc_${MAC}_${HEX(9)}`, { follow, window, document, panel } = boot({ waiting });
    follow();
    window.openBookmark = vi.fn(async (chat) => { follow({ chat }); return true; });
    const fills = () => document.getElementById("questionInput").dispatchEvent(new window.Event("input", { bubbles: true }));
    const opening = window.App.connectPanel.openChanges(other);
    // The page puts the draft of that chat into the field and says so like somebody who types.
    fills();
    await opening;
    expect(window.openBookmark).toHaveBeenCalledWith(other);
    expect(panel()?.textContent || "").not.toContain("its files");
    waiting.push({ own: false, files: 1, list: { chat: other } });
    window.App.connectPanel.refresh();
    expect(panel()?.textContent || "").not.toContain("its files");
    waiting.push({ own: true, files: 2, list: { chat: other, bring() {} } });
    window.App.connectPanel.refresh();
    await settle();
    expect(panel().textContent).toContain("its files");
    // It was one click: closed, it does not open again by itself.
    window.App.connectPanel.shut();
    window.App.connectPanel.refresh();
    expect(window.App.connectPanel.isOpen()).toBe(false);
  });

  it.each([
    ["answered", { waiting: false }],
    ["next question", { question_key: HEX(4) }],
    ["new attempt", { request: "two" }],
    ["removed", null],
    ["same question", { title: "Current title" }],
  ])("rechecks the notification while loading the helper window: %s", async (change, patch) => {
    const { follow, window, button } = boot({ realHelpers: true });
    const { App } = window;
    const pending = window.Promise.withResolvers();
    App.later = { ready: () => false, load: vi.fn(() => pending.promise) };
    App.helperWindow = { open: vi.fn(), told: vi.fn() };
    const rows = App.connectHelpers.create();
    const target = helper(2, "running", { request: "one", waiting: true, question_key: HEX(3) });
    follow({ running: true, turn: work(target) });
    await App.connectPanel.openQuestion(CHAT, target.question_key);
    expect(App.later.load).toHaveBeenCalledWith("helper-window", { quiet: true });
    expect(App.helperWindow.open).not.toHaveBeenCalled();
    const next = patch ? [{ ...target, ...patch }] : [];
    if (!patch || change === "same question") follow({ running: true, turn: work(...next) });
    App.connectHelpers.update(rows, App.connectHelpers.read(next), MAC);
    pending.resolve(true);
    await pending.promise;
    await Promise.resolve();
    if (change === "same question") {
      expect(App.helperWindow.open).toHaveBeenCalledWith(expect.objectContaining({ title: "Current title" }), MAC, button, expect.anything());
    } else expect(App.helperWindow.open).not.toHaveBeenCalled();
  });

  it("never comes by itself, not even when something waits", async () => {
    const { follow, button, panel } = boot();
    follow({ running: true, turn: work(helper(2, "running", { waiting: true })) });
    await settle();
    expect(panel()).toBeNull();
    expect(button.classList.contains("is-asking")).toBe(true);
    expect(button.getAttribute("aria-label")).toContain("waiting for you");
    button.click();
    expect(panel().hidden).toBe(false);
  });

  it("asks the computer when the chat opens and after an answer, not for every step", async () => {
    const { follow, state, button, words } = boot();
    follow({ running: true });
    for (const step of [1, 2, 3]) follow({ running: true, turn: work(helper(2, "running", { step })) });
    await settle();
    expect(state.asked).toEqual([["GET", `/agent/chats/${HEX(1)}/folder`, false]]);
    follow({ running: false });
    await settle();
    expect(state.asked).toHaveLength(2);
    button.click();
    expect(words()).toEqual(["Mac", "Projekte/website", "Open in Finder", "main"]);
  });

  it("hears how the project stands in Git only from a program that can say it", async () => {
    const { follow, button, window, words } = boot();
    const git = window.App.connectGit = { follow: vi.fn(), rows: () => ({ waits: [], work: [{ key: "git:", glyph: "branch", own: true, words: "feat/vat", tail: "", run: vi.fn() }] }) };
    window.App.later = { load: vi.fn(async () => true) };
    const { devices } = window.App.connect;
    follow();
    await settle();
    expect(window.App.later.load).not.toHaveBeenCalled();
    window.App.connect.devices = () => devices().map((device) => ({ ...device, git: true }));
    follow({ running: true });
    follow({ running: false });
    await settle();
    expect(git.follow).toHaveBeenLastCalledWith(expect.objectContaining({ chat: CHAT }), { fresh: true });
    button.click();
    expect(words()).toEqual(["Mac", "Projekte/website", "Open in Finder", "feat/vat"]);
  });

  it("opens the folder with a signature, and only where the computer still has it", async () => {
    const { follow, state, button, document, window } = boot();
    follow();
    await settle();
    button.click();
    [...document.querySelectorAll(".connect-panel-row")].find((node) => node.textContent === "Open in Finder").click();
    await settle();
    expect(state.asked.at(-1)).toEqual(["POST", `/agent/chats/${HEX(1)}/folder/open`, true]);
    const gone = boot({ place: { here: false, branch: "" } });
    gone.follow();
    await settle();
    gone.button.click();
    expect(gone.words()).toEqual(["Mac", "Projekte/website"]);
    expect(window.App.connectPanel.isOpen()).toBe(true);
  });

  it("shows of the folder only what was said of this one, and by the newest answer", async () => {
    const { follow, state, button, words, window } = boot();
    const answers = [];
    window.App.connect.ask.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    follow({ running: true });
    state.listener();
    state.listener();
    await settle();
    expect(answers).toHaveLength(1);
    follow({ running: false });
    expect(answers).toHaveLength(2);
    answers[1]({ here: true, branch: "new" });
    await settle();
    answers[0]({ here: true, branch: "old" });
    await settle();
    button.click();
    expect(words()).toContain("new");
    // The chat has no access any more: neither the branch nor the way there is its own.
    state.project = { access: "own", id: "", name: "" };
    follow({ running: true, turn: work(helper(2)) });
    state.listener();
    await settle();
    expect(words()).not.toContain("new");
    expect(words()).not.toContain("Open in Finder");
  });

  it("a computer that does not know the question is not asked again and again", async () => {
    const { follow, state } = boot({ place: null });
    follow();
    await settle();
    for (let i = 0; i < 3; i += 1) { state.listener(); await settle(); }
    expect(state.asked).toHaveLength(1);
  });

  it("copies the conversation only when it changed", () => {
    const { follow } = boot();
    const past = vi.fn(() => []);
    follow({ past });
    follow({ past, running: true });
    expect(past).toHaveBeenCalledTimes(1);
    follow({ past, key: "other" });
    expect(past).toHaveBeenCalledTimes(2);
  });

  it("takes a helper of this chat while it stands open, and lets go of it on the way back", () => {
    const { follow, button, window, document } = boot();
    const { connectPanel } = window.App;
    follow({ turn: work(helper(2)) });
    const id = (number) => `pc_${MAC}_${HEX(number)}`;
    const leave = vi.fn();
    button.click();
    expect(connectPanel.take(id(3), "Another", { leave })).toBeNull();
    expect(connectPanel.take(id(2), "Helper 2", { leave })).not.toBeNull();
    expect(document.querySelector(".connect-panel-level.is-below h2").textContent).toBe("Helper 2");
    document.querySelector(".connect-panel-back").click();
    expect(leave).toHaveBeenCalledTimes(1);
    expect(document.getElementById("connectPanel").classList.contains("is-deeper")).toBe(false);
  });

  describe("a helper opened by itself", () => {
    const id = (number) => `pc_${MAC}_${HEX(number)}`;
    function read(options, helpers = [helper(2), helper(3)]) {
      const env = boot(options);
      env.follow({ turn: work(...helpers) });
      const leave = vi.fn(), row = env.document.body.appendChild(env.document.createElement("button"));
      const host = env.window.App.connectPanel.take(id(2), "Helper 2", { leave, from: row });
      return { ...env, leave, row, host, connectPanel: env.window.App.connectPanel, beside: () => env.document.body.classList.contains("is-helper-beside"), back: env.document.querySelector(".connect-panel-back") };
    }

    it("stands beside the chat without a way to a panel nobody opened, and goes as a whole", () => {
      const { host, connectPanel, beside, back, panel, leave, row, document } = read();
      expect(host).not.toBeNull();
      expect([connectPanel.isOpen(), connectPanel.isAlone(), beside(), back.hidden]).toEqual([true, true, true, true]);
      expect(document.getElementById(panel().getAttribute("aria-labelledby")).textContent).toBe("Helper 2");
      const input = host.appendChild(document.createElement("textarea"));
      input.value = "日本語";
      expectWordSelection(input, ["Escape"]);
      expect(connectPanel.isOpen()).toBe(true);
      expect(leave).not.toHaveBeenCalled();
      expect(pressKey(input, "Escape")).toBe(true);
      expect([connectPanel.isOpen(), connectPanel.isAlone(), beside(), back.hidden, panel().hidden]).toEqual([false, false, false, false, true]);
      expect(leave).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(row);
    });

    it("has a window where the panel would cover the chat, or the chat had no room left", () => {
      expect(read({ wide: false }).host).toBeNull();
      const { follow, window, document } = boot();
      follow({ turn: work(helper(2)) });
      document.body.classList.add("workspace-view-docked");
      expect(window.App.connectPanel.take(id(2), "Helper 2", {})).toBeNull();
      expect(window.App.connectPanel.isOpen()).toBe(false);
    });

    it("keeps its words and its width until it has slid out", () => {
      vi.useFakeTimers();
      try {
        const { connectPanel, beside, panel, leave } = read({ calm: false });
        connectPanel.back();
        expect([connectPanel.isOpen(), panel().hidden, panel().classList.contains("is-deeper"), beside()]).toEqual([false, false, true, true]);
        expect(leave).not.toHaveBeenCalled();
        vi.runAllTimers();
        expect([panel().hidden, panel().classList.contains("is-deeper"), beside()]).toEqual([true, false, false]);
        expect(leave).toHaveBeenCalledTimes(1);
      } finally { vi.useRealTimers(); }
    });

    it("lets the next one and the whole panel in while it still slides out", () => {
      vi.useFakeTimers();
      try {
        const { connectPanel, button, beside, back, panel, leave, row } = read({ calm: false });
        connectPanel.back();
        expect(connectPanel.take(id(3), "Helper 3", { leave: () => {}, from: row })).not.toBeNull();
        vi.runAllTimers();
        expect([connectPanel.isAlone(), beside(), panel().hidden, leave.mock.calls.length]).toEqual([true, true, false, 1]);
        connectPanel.back();
        button.click();
        vi.runAllTimers();
        expect([connectPanel.isOpen(), connectPanel.isAlone(), beside(), back.hidden, panel().hidden, panel().classList.contains("is-deeper")]).toEqual([true, false, false, false, false, false]);
      } finally { vi.useRealTimers(); }
    });

    it("leaves the button for the rest of the chat's in place", () => {
      const { button, connectPanel, beside, panel, back } = read();
      expect(button.getAttribute("aria-expanded")).toBe("false");
      button.click();
      expect([connectPanel.isOpen(), connectPanel.isAlone(), beside(), back.hidden, panel().classList.contains("is-deeper")]).toEqual([true, false, false, false, false]);
      expect(button.getAttribute("aria-expanded")).toBe("true");
    });

    it("makes way for what opens over it, and is never opened under that", async () => {
      const { document, connectPanel, button, follow } = read();
      document.body.classList.add("file-viewer-docked");
      await settle();
      expect(connectPanel.isOpen()).toBe(false);
      document.body.classList.remove("file-viewer-docked");
      follow({ turn: work(helper(2)) });
      button.click();
      document.body.classList.add("side-chat-docked");
      expect(connectPanel.take(id(2), "Helper 2", {})).toBeNull();
      expect(connectPanel.isOpen()).toBe(true);
    });

    it("leaves with its chat, and gives way to another level for good", () => {
      const { connectPanel, follow } = read();
      follow({ chat: id(9) });
      expect(connectPanel.isOpen()).toBe(false);
      const other = read();
      expect(other.connectPanel.enter(other.row, { kind: "browser", title: "Browser" })).not.toBeNull();
      expect([other.connectPanel.isAlone(), other.beside(), other.back.hidden, other.leave.mock.calls.length]).toEqual([false, false, false, 1]);
      other.connectPanel.back();
      expect(other.connectPanel.isOpen()).toBe(true);
    });
  });

  const answer = (id) => ({ id, agent_activity: [], changes: { files: [{ path: `${id}.js`, kind: "changed", added: 1, removed: 0, lines: true }], more: 0 } });

  it("shows the latest turns once the project files arrive", async () => {
    const { follow, button, document, window } = boot();
    let release;
    window.App.later = { load: vi.fn(() => new Promise(resolve => { release = resolve; })) };
    follow({ turn: answer("t1") });
    button.click();
    expect(window.App.later.load).not.toHaveBeenCalledWith("project-files");
    [...document.querySelectorAll(".connect-panel-row")].find(node => node.textContent.startsWith("Changes")).click();
    expect(window.App.later.load).toHaveBeenCalledWith("project-files");
    follow({ key: "k2", past: () => [answer("t1")], turn: answer("t2") });
    release(true);
    await settle();
    expect([...document.querySelectorAll("[data-turn]")].map(node => node.dataset.turn)).toEqual(["t2", "t1"]);
  });

  it.each([true, false])("a late file load leaves a newer panel level alone (loaded: %s)", async loaded => {
    const { follow, button, document, window } = boot();
    let release;
    window.App.later = { load: () => new Promise(resolve => { release = resolve; }) };
    follow({ turn: answer("t1") });
    button.click();
    const row = [...document.querySelectorAll(".connect-panel-row")].find(node => node.textContent.startsWith("Changes"));
    row.click();
    const other = window.App.connectPanel.enter(row, { kind: "browser", title: "Browser" });
    other.textContent = "another view";
    release(loaded);
    await settle();
    expect(window.App.connectPanel.level()).toBe("browser");
    expect(other.textContent).toBe("another view");
  });

  it("never draws a late file list over the changes of another chat", async () => {
    const { follow, button, document, window } = boot();
    const pending = [];
    window.App.later = { load: name => name === "project-files" ? new Promise(resolve => pending.push(resolve)) : Promise.resolve(true) };
    const changes = () => [...document.querySelectorAll(".connect-panel-row")].find(node => node.textContent.startsWith("Changes")).click();
    follow({ turn: answer("t1") });
    button.click();
    changes();
    follow({ chat: `pc_${MAC}_${HEX(9)}`, turn: answer("t2") });
    changes();
    expect(pending).toHaveLength(2);
    pending[0](true);
    await settle();
    expect(document.querySelector("[data-turn]")).toBeNull();
    pending[1](true);
    await settle();
    expect([...document.querySelectorAll("[data-turn]")].map(node => node.dataset.turn)).toEqual(["t2"]);
  });

  it("returns to the changes button when the file bundle could not load", async () => {
    const { follow, button, document, window } = boot();
    window.App.later = { load: async () => false };
    follow({ turn: answer("t1") });
    button.click();
    const row = [...document.querySelectorAll(".connect-panel-row")].find(node => node.textContent.startsWith("Changes"));
    row.click();
    await settle();
    expect(window.App.connectPanel.level()).toBe("");
    expect(document.activeElement).toBe(row);
  });

  it("keeps the original order, review and undo context for the files of a separate answer", () => {
    const { follow, button, window, document } = boot();
    const { App } = window;
    const files = [{ path: "other.txt", other: true }, { path: "mine.txt", undo: true }];
    const turn = { id: "earlier", changes: { files }, agent_settings: { picked: HEX(3) },
      agent_activity: [{ name: "vm_exec", command: "git commit" }], agent_review: { audit: { process: [] } } };
    App.changedFileRows = { forTurn: vi.fn(), draw: vi.fn() };
    follow({ past: () => [turn] });
    button.click();
    [...document.querySelectorAll(".connect-panel-row")].find(node => node.textContent.startsWith("Files by answer")).click();
    const [[source]] = App.changedFileRows.forTurn.mock.calls;
    expect(source).toEqual({ ...turn, plan_chat: CHAT });
    expect(source.changes.files).toBe(files);
    expect(App.connectPanel.separate({ ...turn, plan_chat: CHAT })).toBe(true);
    expect(App.connectPanel.separate({ plan_chat: CHAT })).toBe(false);
  });

  it("keeps the focus on a file when another answer comes with changes", () => {
    const { follow, button, document, window } = boot();
    follow({ turn: answer("t1") });
    button.click();
    [...document.querySelectorAll(".connect-panel-row")].find((node) => node.textContent.startsWith("Changes")).click();
    const row = document.querySelector('[data-turn="t1"] button');
    row.focus();
    follow({ key: "k2", past: () => [answer("t1")], turn: answer("t2") });
    expect([...document.querySelectorAll("[data-turn]")].map((node) => node.dataset.turn)).toEqual(["t2", "t1"]);
    expect(document.activeElement).toBe(row);
  });

  it("stays beside the next chat on a wide page and closes over a narrow one", () => {
    const other = `pc_${MAC}_${HEX(9)}`;
    for (const wide of [true, false]) {
      const { follow, button, window } = boot({ wide });
      follow();
      button.click();
      follow({ chat: other });
      expect(window.App.connectPanel.isOpen()).toBe(wide);
    }
  });

  it("changes the accessible title only for the open level without replacing its files", () => {
    const { follow, window, document, panel } = boot();
    follow();
    const ui = window.App.connectPanel;
    const body = ui.enter(null, { kind: "git", title: "feature" });
    const title = document.getElementById(panel().getAttribute("aria-labelledby"));
    ui.retitle("git", "No branch");
    ui.retitle("project", "Shop");
    expect(title.textContent).toBe("No branch");
    expect(body.isConnected).toBe(true);
  });

  it("a running project has its row first and opens one level down, from the chat as well", async () => {
    const { follow, button, window, words, panel } = boot();
    const listeners = [];
    const projects = [{ id: "p1", title: "Shop", state: "up" }, { id: "p2", title: "Api", state: "ended" }];
    window.App.connectProjects = { able: () => true, of: () => projects, words: (chat, project) => (project.state === "ended" ? "Crashed" : ""), subscribe: (listener) => listeners.push(listener) };
    window.App.projectView = { open: vi.fn() };
    follow();
    await settle();
    button.click();
    expect(words().slice(0, 2)).toEqual(["Shop", "Api"]);
    const details = panel().querySelector(".connect-panel-tools");
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Crashed");
    expect(details.textContent).not.toContain("Shop");
    details.open = true;
    follow();
    expect(details.open).toBe(true);
    [...panel().querySelectorAll("button")].find((node) => node.textContent.includes("Shop")).click();
    expect(window.App.projectView.open).toHaveBeenCalledWith(CHAT, "p1", expect.anything());
    const leave = vi.fn();
    expect(window.App.connectPanel.enter(null, { kind: "project", title: "Shop", leave })).not.toBe(null);
    expect(panel().dataset.level).toBe("project");
    window.App.connectPanel.back();
    expect([leave.mock.calls.length, panel().dataset.level]).toEqual([1, undefined]);
  });

  it("over the chat it makes room and comes back as it was, and the browser's step back closes it", () => {
    const { follow, window } = boot({ wide: false });
    follow();
    const { connectPanel: panel } = window.App, leave = vi.fn();
    expect(panel.stepBack()).toBe(false);
    panel.enter(null, { kind: "project", title: "Shop", leave });
    panel.rest();
    expect([panel.isOpen(), leave.mock.calls.length]).toEqual([false, 0]);
    expect([panel.wake(null), panel.isOpen()]).toEqual([true, true]);
    expect([panel.stepBack(), leave.mock.calls.length, panel.isOpen()]).toEqual([true, 1, true]);
    expect([panel.stepBack(), panel.isOpen(), panel.stepBack()]).toEqual([true, false, false]);
    expect(panel.wake(null), "nothing is left to come back to").toBe(false);
  });

  it("forgets everything with the account", async () => {
    const { follow, button, window, panel } = boot();
    follow();
    button.click();
    window.auth.currentUser = null;
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: null } }));
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(button.hidden).toBe(true);
    expect(panel().hidden).toBe(true);
  });

  it("sums the changes only of a chat it has whole", () => {
    const { follow, button, window, document } = boot();
    const answer = id => ({ id, agent_activity: [], changes: { files: [{ path: "a.txt", kind: "update", added: 3, removed: 1 }], more: 0 } });
    let turns = [{ ...answer("t1"), earlier: { chat: CHAT, cursor: "c" } }];
    window.App.chatPages = { join: () => turns, turns: () => turns };
    follow({ turn: answer("t2") });
    button.click();
    const row = () => [...document.querySelectorAll(".connect-panel-row")].find((node) => node.textContent.startsWith("Changes")).textContent;
    expect(row()).toBe("Changes");
    turns = [answer("t0"), answer("t1")];
    window.dispatchEvent(new window.CustomEvent("consensio:chat-pages", { detail: { chat: CHAT } }));
    expect(row()).toBe("Changes+9\u22123");
  });

  it("takes no level of a chat that is no longer the open one", () => {
    const { follow, window, document } = boot();
    const panel = window.App.connectPanel, other = `pc_${MAC}_${HEX(9)}`;
    follow();
    follow({ chat: other });
    expect(panel.enter(null, { kind: "project", chat: CHAT, title: "Shop", leave() {} })).toBe(null);
    expect(document.querySelector("#connectPanel.is-open, .project-view")).toBe(null);
    expect(panel.enter(null, { kind: "project", chat: other, title: "Shop", leave() {} })).not.toBe(null);
  });

  it("says that the chat works in a copy, keeps what is only there out of what waits, and discards it", async () => {
    const project = { access: "folder", id: "1".repeat(12), name: "website", copy: true };
    const { follow, button, words, window, document } = boot({ project, waiting: [{ own: true, answer: CHAT, files: 2, list: {} }] });
    window.App.connectCopy = { drop: vi.fn() };
    follow();
    await settle();
    expect(button.classList.contains("is-asking")).toBe(false);
    button.click();
    expect(words()).toEqual(expect.arrayContaining(["Works in a copy of its own", "Discard the copy", "2 files not in your project yet"]));
    [...document.querySelectorAll(".connect-panel-row")].find((row) => row.textContent === "Discard the copy").click();
    expect(window.App.connectCopy.drop).toHaveBeenCalledWith(CHAT);
    follow({ running: true });
    expect(words()).not.toContain("Discard the copy");
    expect(words()).toContain("Works in a copy of its own");
  });

  describe("with the running helpers moved beside the chat", () => {
    const KEPT = "consensio.linesBeside";
    function team(options = {}) {
      const env = boot({ realHelpers: true, bar: true, ...options });
      const { window, document } = env, { App } = window;
      App.sideLane = () => App.helperBar.settle();
      const raw = (number, state = "running", more = {}) => ({ id: HEX(number), request: `r${number}`, title: `Helper ${number}`, provider: "claude", state, ...more });
      const run = (helpers, { running = true, past = [], key = "k", chat = CHAT } = {}) => {
        const events = helpers.length ? [{ kind: "tool", id: "a/tool", name: "delegate", helpers }] : [];
        env.follow({ chat, key, running, past: () => past, turn: running ? null : { id: "t1", agent_activity: events }, events });
        App.helperBar.follow({ key, running, device: MAC, events });
      };
      const field = document.getElementById("helperBar");
      const names = (list) => [...document.querySelectorAll(`.connect-panel-team > ${list} .helper-name`)].map((node) => node.textContent);
      return { ...env, App, raw, run, field, now: () => names(".helper-rows"), before: () => names(".connect-panel-earlier"),
        slot: () => document.querySelector(".helpers-slot"), there: () => field.querySelector(".bar-move"), back: () => document.querySelector(".helpers-slot [aria-label='Show the helpers over the message field']") };
    }

    it("moves them into its own section after the plan, with the earlier ones, and back", async () => {
      const { window, document, raw, run, field, now, before, slot, there, back } = team();
      const past = [{ id: "t0", agent_activity: [{ name: "delegate", helpers: [raw(9, "done")] }] }];
      run([raw(1), raw(2)], { past });
      expect([field.hidden, there().hidden, document.getElementById("connectPanel")]).toEqual([false, false, null]);
      there().click();
      await settle();
      expect([field.hidden, now(), before()]).toEqual([true, ["Helper 1", "Helper 2"], ["Helper 9"]]);
      expect(document.activeElement).toBe(back());
      expect(window.localStorage.getItem(KEPT)).toBe("on");
      const blocks = [...document.querySelectorAll(".connect-panel-level .connect-panel-scroll > *, .connect-panel-own > *")].filter(one => !one.matches(".connect-panel-more, .connect-panel-own"));
      expect(blocks[blocks.indexOf(document.querySelector(".plan-slot")) + 1]).toBe(document.querySelector(".connect-panel-team"));
      expect(document.querySelectorAll(".connect-panel-team")).toHaveLength(1);
      run([raw(1, "done"), raw(2)], { past });
      expect([field.hidden, document.querySelector(".connect-panel-done").textContent]).toEqual([true, "1 of 2 done"]);
      back().click();
      await settle();
      expect([field.hidden, slot().hidden, now(), before()]).toEqual([false, true, [], ["Helper 9"]]);
      expect(document.activeElement).toBe(there());
      expect(window.localStorage.getItem(KEPT)).toBe("off");
    });

    it("has them over the field whenever its section can't be seen", async () => {
      const { window, document, App, raw, run, field, there, button } = team();
      run([raw(1)]);
      there().click();
      await settle();
      expect(field.hidden).toBe(true);
      App.connectPanel.enter(null, { kind: "project", title: "Site" });
      await settle();
      expect(field.hidden).toBe(false);
      App.connectPanel.back();
      await settle();
      expect(field.hidden).toBe(true);
      document.body.classList.add("file-viewer-docked");
      await settle();
      expect([field.hidden, there().hidden]).toEqual([false, true]);
      document.body.classList.remove("file-viewer-docked");
      await settle();
      expect(field.hidden).toBe(true);
      App.connectPanel.shut();
      await settle();
      expect([field.hidden, window.localStorage.getItem(KEPT)]).toEqual([false, "on"]);
      button.click();
      await settle();
      expect(field.hidden).toBe(true);
    });

    it("comes up from one level down when they are moved", async () => {
      const { App, raw, run, field, there, now } = team();
      run([raw(1)]);
      App.connectPanel.open();
      App.connectPanel.enter(null, { kind: "project", title: "Site" });
      await settle();
      there().click();
      await settle();
      expect([field.hidden, App.connectPanel.level(), now()]).toEqual([true, "", ["Helper 1"]]);
    });

    it("keeps them over the field on a narrow page, and lists them where it covers that", async () => {
      const { raw, run, field, there, now, button } = team({ wide: false });
      run([raw(1)]);
      expect([field.hidden, there().hidden]).toEqual([false, true]);
      button.click();
      await settle();
      expect([field.hidden, now()]).toEqual([false, ["Helper 1"]]);
    });

    it("still says that a helper asks", async () => {
      const { document, raw, run, there, words } = team();
      run([raw(1)]);
      there().click();
      await settle();
      run([raw(1, "running", { waiting: true })]);
      expect(document.getElementById("helperQuestionStatus").textContent).toBe("Helper 1 has a question");
      expect(words()[0]).toBe("Helper 1 has a question");
      expect(document.querySelector(".connect-panel-team .helper-sign").dataset.state).toBe("asking");
    });

    it("puts the finished ones away among the earlier ones, until one works again", async () => {
      const { document, raw, run, field, there, now, before, slot } = team();
      run([raw(1)]);
      there().click();
      await settle();
      const hide = () => slot().querySelector("[aria-label='Hide finished helpers']");
      expect(hide().hidden).toBe(true);
      run([raw(1, "done")]);
      expect(hide().hidden).toBe(false);
      hide().focus();
      hide().click();
      expect([field.hidden, slot().hidden, now(), before()]).toEqual([true, true, [], ["Helper 1"]]);
      expect(document.querySelector(".connect-panel-earlier").open).toBe(false);
      expect(document.activeElement).toBe(document.getElementById("connectPanel"));
      run([raw(1, "done"), raw(2)]);
      expect([field.hidden, slot().hidden, now(), before()]).toEqual([true, false, ["Helper 1", "Helper 2"], []]);
      run([raw(1, "done"), raw(2, "done")]);
      hide().click();
      run([raw(1, "done"), raw(2, "done")], { running: false });
      expect([now(), before()]).toEqual([[], ["Helper 1", "Helper 2"]]);
    });

    it("keeps the list when the run ends, without the way back over the field", async () => {
      const { document, raw, run, field, there, now, slot } = team();
      run([raw(1)]);
      there().click();
      await settle();
      run([raw(1, "done")], { running: false });
      expect([field.hidden, slot().hidden, now()]).toEqual([true, true, ["Helper 1"]]);
      expect(document.activeElement).toBe(document.getElementById("connectPanel"));
    });
  });
});
