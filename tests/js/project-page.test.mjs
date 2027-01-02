/**
 * The page of one project (static/js/project-page.js) and the project chat
 * that hands out its tasks (chat-projects.js "The project chat",
 * docs/connect.md "Koordinierender Chat").
 */
import { readFileSync, readdirSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 11, 28, 15, 0).getTime();
const MAC = "d".repeat(16), FOLDER = `${MAC}/${"f".repeat(12)}`, OWN = "p_aaaaaaaaaaaa";
const HEX = (number) => number.toString(16).padStart(32, "0");
const chat = (number) => `pc_${MAC}_${HEX(number)}`;
const at = (hours) => new Date(NOW - hours * 3600000).toISOString();
const index = readFileSync("templates/index.html", "utf8");
const GERMAN = Object.assign({}, ...readdirSync("app/i18n/de").filter((name) => name.startsWith("app-") || name === "shared.json").map((name) => JSON.parse(readFileSync(`app/i18n/de/${name}`, "utf8"))));
const PAGE = index.slice(index.indexOf('<main id="projectPage"'), index.indexOf("</main>", index.indexOf('<main id="projectPage"')) + 7);

// `comes`: what an opening leads to (firebase.js openBookmark). `before`: the chat the page was opened from.
function boot({ chats = [], tasks = [], project = FOLDER, device = {}, next = null, projects = [], comes = () => true, before = "", view = {}, status = "ready", temporary = {}, placed = {}, lang = "en" } = {}) {
  const state = { tasks, next, status, streams: true, devices: [{ id: MAC, name: "Mac", online: true, coordinates: true, ...device }], heard: null, changed: null,
    view: { shown: before, opening: "", awaited: false, intent: 0, ...view } };
  let window;
  const said = (type) => window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type } }));
  const open = vi.fn(async (id, options) => {
    if (!options?.unasked) state.view.intent += 1;
    const there = await comes(id);
    if (there) { state.view.shown = id; said("saved-view"); }
    return there;
  });
  const calls = { open, suggest: vi.fn(), stop: vi.fn(), drop: vi.fn(), request: vi.fn(async () => ({})), start: vi.fn(), pick: vi.fn(), onward: vi.fn(), back: vi.fn(), page: vi.fn(), tile: vi.fn(), follow: vi.fn(), closed: vi.fn(), blank: vi.fn(), along: vi.fn() };
  const { document } = { window } = loadScripts([...(lang === "de" ? ["static/js/i18n.js", "static/js/app-text.js"] : []), "static/js/app-core.js", "static/js/popover.js", "static/js/chat-list.js", "static/js/chat-projects.js", "static/js/chat-about.js",
    "static/js/task-rows.js", "static/js/project-menu.js", "static/js/project-page.js"], {
    body: `<button id="newRunButton"></button><button id="sidebarProjects" hidden><span class="sidebar-tasks-sign"></span></button><input id="chatSearch"><span id="heroProjectName"></span><textarea id="questionInput"></textarea>
      <div id="bookmarksContainer">${chats.map((meta) => `<div class="bookmark" data-id="${meta.id}"><p></p><button class="bookmark-menu-button"></button></div>`).join("")}<button id="bookmarksLoadMore"></button></div>${PAGE}`,
    before(win) {
      if (lang === "de") { win.__consensI18n = { lang, entries: GERMAN }; win.document.documentElement.lang = lang; }
      win.bookmarksData = chats;
      win.Date.now = () => NOW;
      win.requestAnimationFrame = (run) => win.setTimeout(run, 0);
      win.location.hash = project && `#${encodeURIComponent(project)}`;
      win.openBookmark = calls.open;
      win.document.addEventListener("click", (event) => { if (event.target.id === "newRunButton") Object.assign(state.view, { shown: "", opening: "", intent: state.view.intent + 1 }); });
      win.matchMedia = () => ({ matches: false, addEventListener() {} });
      win.__consensioAuthState = { known: true, uid: "u1" };
      win.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ bookmarks: [] }) }));
      const parts = (id) => { const [, computer, own] = /^pc_([^_]+)_(.+)$/.exec(id) || []; return own ? { device: computer, chat: own } : null; };
      const folderOf = (id) => (parts(id) ? { key: FOLDER, id: FOLDER.slice(17), name: "shop", device: MAC, place: "~/dev/shop" } : null);
      win.App = {
        runRegistry: { visible: () => null, getSelectedConversationIdentity: () => (state.view.shown ? { bookmarkId: state.view.shown } : null), opening: () => state.view.opening, awaited: () => state.view.awaited, intent: () => state.view.intent },
        temporaryChat: { current: () => null, armed: () => false, arm() {}, ...temporary }, agentChat: { suggest: calls.suggest },
        connect: { chat: parts, chatComputer: () => "Mac", isTemporary: () => false, status: () => state.status, allowed: () => ["claude"],
          devices: () => state.devices, deviceName: () => "Mac", request: calls.request, subscribe(listener) { state.heard = listener; } },
        connectTasks: { rests: () => false, endedAt: (id) => state.ends?.[id] || 0, all: () => state.tasks, get: (id) => state.tasks.find((task) => task.id === id) || null, gist: (id) => state.tasks.find((task) => task.id === id)?.gist || `Gist ${id.slice(-1)}`, partOf: (meta) => (meta?.task && !meta.task.taken ? meta.task.by : ""), connected: () => true, heard: () => state.streams !== false,
          // Its row says how a project chat stands with all it gave away (connect-tasks.js).
          whole(id, own) {
            const open = state.tasks.filter((task) => chats.find((meta) => meta.id === task.id)?.task?.by === id && task.state !== "done"), asks = open.find((task) => task.state === "asking");
            return open.length && own?.state !== "asking" ? { state: asks ? "asking" : open[0].state, asks: asks?.asks || "", alone: own } : own;
          },
          line: (task) => task.asks || task.gist || `${task.state} words`, age: () => "2 min", sentAt: () => 0,
          canResume: (task) => task.state === "failed", freeAt: () => 0, stop: calls.stop, resume: vi.fn(), subscribe(listener) { state.changed = listener; } },
        connectFolders: { of: folderOf, ofRow: (row) => folderOf(row.dataset.id), decorate() {}, start: calls.start, pick: calls.pick,
          places: (rows) => (rows.length ? [{ id: FOLDER, name: "shop", hint: "", folder: folderOf(rows[0].dataset.id), rows }] : []), projects: (places) => places },
        connectAccess: { next: () => state.next, along: calls.along, blank: calls.blank, inside() {}, chip() {} },
        // The card of a question is order-asks.js's; here it says which one it follows.
        orderAsks: { follow(task, told) { calls.follow(task.id); calls.told = told; return { close: calls.closed }; },
          draw(host, reader, task, focus) { calls.focus = focus; host.hidden = !task.ready; if (task.ready && !host.firstElementChild) host.innerHTML = `<div class="agent-hold-card ${task.ready}"><div class="agent-hold-body"><div class="agent-hold-title">${task.asks}</div></div><button class="agent-ask-choice">Yes</button></div>`; } },
        agentActivity: { stepWords: (step) => (step?.name === "odd" ? "Working on a step…" : ""), sentences: (text) => text.split(/(?<=[.!?]) /) }, agentWorkspace: { pictureTile: calls.tile },
        projectsPage: { timeOf: (time) => `day ${Math.round((NOW - time) / 86400000)}`, moving: () => state.moving === true },
        watch: { onward: calls.onward, openProjects: calls.back, openProject: calls.page }, planLater: { drop: calls.drop, button: () => null },
        inbox: { on: () => false, when: () => "Mon" },
      };
      calls.tile.mockImplementation((id, picture) => Object.assign(win.document.createElement("figure"), { className: "agent-vm-picture", id: `${id.slice(-1)} ${picture.id}` }));
    },
  });
  window.App.chatProjects.adopt(projects, { placed });
  document.getElementById("projectPage").hidden = false;
  window.App.chatList.sync();
  const draw = () => window.App.projectPage.render();
  draw();
  const body = document.body.classList;
  return { window, document, state, calls, draw, said, projects: window.App.chatProjects, field: () => body.contains("is-project-laid"), changed: (page) => window.dispatchEvent(new window.CustomEvent("consensio:view-changed", { detail: { page } })) };
}

const row = (number, hours, more = {}) => ({ id: chat(number), title: `Chat ${number}`, timestamp: at(hours), ...more });
const task = (number, state, more = {}) => ({ id: chat(number), title: `Chat ${number}`, state, plan: "claude", since: NOW - 60000, ended: ["done", "failed"].includes(state) ? NOW - number * 1000 : 0, device: MAC, ...more });
// The page as it is read from top to bottom: what asks, what works (~) and the results, each with the chat it is from.
const words = (node, part) => { const found = node.querySelector(part); return found && !found.closest("[hidden]") ? found.textContent : ""; };
const entry = (node) => [words(node, ".project-from-name"), words(node, ".project-entry-words"), words(node, ".project-entry-time")].filter(Boolean).join(" | ");
const counts = document => [...document.querySelectorAll(".project-counts button:not([hidden])")].map(node => node.textContent);
const says = document => words(document, "#projectPageStanding");
const read = (document) => [
  ...[...document.querySelectorAll("#projectPageAsks > .project-ask:not(.is-leaving)")].map((card) => `? ${[words(card, ".project-from"), words(card, ".project-ask-words") || words(card, ".agent-hold-title")].filter(Boolean).join(" | ")}`),
  ...[...document.querySelectorAll("#projectPageWorking > li, #projectPageWaiting > li")].map((node) => `~ ${entry(node)}`), ...[...document.querySelectorAll(".project-results > li")].map(entry)];
const lead = (hours, more = {}) => row(1, hours, { coordinates: true, ...more });
const given = (number, hours, state = "done", more = {}) => row(number, hours, { task: { by: chat(1), serves: ["t1"], begun: at(10 - number / 10), state, code: "", ...more } });
const menu = (document) => { document.getElementById("projectPageMenu").click(); return [...document.querySelectorAll(".bookmark-menu > *")].map((item) => item.textContent); };
const pick = (document, label) => [...document.querySelectorAll(".bookmark-menu-item")].find((item) => item.textContent === label).click();
const COORDINATES = { device: MAC, access: "folder", id: "f".repeat(12) };

// The older chats of an own project are asked for with the page: they come before the window goes.
afterEach(() => new Promise((resolve) => setTimeout(resolve)));

describe("the page of a project", () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("rejects a send when the address has changed before the field follows", () => {
    const { window, calls } = boot({ chats: [row(1, 1)] });
    const page = window.App.projectPage;
    expect(page.target()).toBe(FOLDER);
    window.history.replaceState({}, "", "/app/project#another");
    expect(page.target()).toBeNull();
    expect(page.show()).toBe(false);
    expect(calls.onward).not.toHaveBeenCalled();
  });

  it("says first what waits for the person, then what is at work and at what, then the updates, the newest first", () => {
    const { document } = boot({ chats: [1, 2, 3, 4, 5, 6, 7].map((number) => row(number, number === 6 ? 80 : 1)),
      tasks: [task(1, "running"), task(2, "queued"), task(3, "failed", { gist: "The limit is reached." }), task(4, "done", { gist: "The mail is friendlier." }), task(5, "asking", { asks: "Which one?" }), task(7, "done")] });
    expect([says(document), counts(document)]).toEqual(["1 task is working, 2 need you", ["1 waiting", "2 done"]]);
    expect(read(document)).toEqual(["? Chat 5 | Which one?", "? Chat 3 | The limit is reached.", "~ Chat 1 | running words",
      "Chat 4 | The mail is friendlier. | day 0", "Chat 7 | Gist 7 | day 0", "Chat 6 | Gist 6 | day 3"]);
    document.getElementById("projectPageWait").click();
    expect(read(document)[3]).toBe("~ Chat 2 | queued words");
    expect(document.getElementById("projectPageTitle").textContent).toBe("shop");
    expect([...document.querySelectorAll(".project-results .project-entry-sign:not([hidden])")].map((sign) => sign.getAttribute("aria-label"))).toEqual(["Done, not opened yet", "Done, not opened yet"]);
  });

  it("opens the chat of a row, from which Back leads here", () => {
    const { document, calls } = boot({ chats: [row(1, 1), row(3, 30)], tasks: [task(1, "running")] });
    document.querySelector("#projectPageWorking button").click();
    expect([calls.onward.mock.calls, calls.open.mock.lastCall]).toEqual([[[chat(1)]], [chat(1)]]);
    document.querySelector("#projectPageNewest button").click();
    expect(calls.onward).toHaveBeenLastCalledWith(chat(3));
  });

  it.each([true, false])("keeps the project in place during a touch opening and prepares only the current destination (still here: %s)", still => {
    const { window, document, calls } = boot({ chats: [row(1, 1), row(3, 30)], tasks: [task(1, "running")] });
    window.matchMedia = () => ({ matches: true });
    const prepareThread = vi.fn();
    window.App.nativeChat = { prepareThread };
    calls.open.mockImplementationOnce(() => {});
    document.querySelector("#projectPageWorking button").click();
    const [opening, { fromProject }] = calls.open.mock.lastCall;
    expect(opening).toBe(chat(1));
    expect(calls.onward).not.toHaveBeenCalled();
    expect(prepareThread).not.toHaveBeenCalled();
    if (!still) window.location.hash = "#another";
    expect(fromProject()).toBe(still);
    expect(calls.onward).toHaveBeenCalledTimes(still ? 1 : 0);
    expect(prepareThread).toHaveBeenCalledTimes(still ? 1 : 0);
    if (still) expect(calls.onward.mock.invocationCallOrder[0]).toBeLessThan(prepareThread.mock.invocationCallOrder[0]);
  });

  it("has one row for each task: the last it posted while it works, then its result, with its last picture", () => {
    const pictures = ["f_1", "f_2", "f_3"].map((id) => ({ id, width: 400, height: 300, title: "" }));
    const updates = [{ id: "u1", at: at(3), text: "The cart stands.", pictures: ["f_1", "f_2"] }, { id: "u2", at: at(1), text: "Now the mail.", pictures: ["gone"] }];
    const { document, state, draw, calls } = boot({ chats: [lead(2), given(2, 0, "running", { pictures, updates })], tasks: [task(2, "running")] });
    const shown = () => [...document.querySelectorAll(".project-results > li")].map((node) => [...node.querySelectorAll("figure")].map((tile) => tile.id));
    expect([read(document), shown()]).toEqual([["~ Chat 2 | running words", "Chat 2 | Now the mail. | day 0"], [[]]]);
    // A newer one takes the place of the one before in the same row.
    const node = document.querySelector("#projectPageNewest > li");
    updates.push({ id: "u3", at: at(0.5), text: "Two drafts.", pictures: ["f_1", "f_2"] });
    draw();
    expect([read(document)[1], shown(), document.querySelector("#projectPageNewest > li") === node]).toEqual(["Chat 2 | Two drafts. | day 0", [["2 f_1", "2 f_2"]], true]);
    // The result takes over, with the last picture. It opens large and pages through all the task has shown.
    state.tasks = [task(2, "done", { gist: "The cart is ready." })];
    draw();
    expect([read(document)[0], shown(), read(document).filter((line) => line.startsWith("Chat 2"))]).toEqual(["Chat 2 | The cart is ready.", [["2 f_3"], []], ["Chat 2 | The cart is ready."]]);
    expect(document.querySelector(".project-entry-pictures").inert).toBe(false);
    const [, , among, all] = calls.tile.mock.lastCall;
    expect([among("f_2").index, among("f_2").gallery.map((one) => one.fileId), all]).toEqual([1, ["f_1", "f_2", "f_3"], pictures]);
  });

  it("shows the pictures that were posted together, and has the last post where a task ended without words", () => {
    const pictures = ["f_1", "f_2"].map((id) => ({ id, width: 400, height: 300, title: "" }));
    const updates = [{ id: "u1", at: at(3), text: "Two drafts.", pictures: ["f_1", "f_2"] }];
    const tiles = (document) => [...document.querySelectorAll("#projectPageNewest figure")].map((tile) => tile.id);
    const done = boot({ chats: [given(2, 1, "done", { pictures, updates })] }).document;
    expect([read(done), tiles(done)]).toEqual([["Chat 2 | Gist 2"], ["2 f_1", "2 f_2"]]);
    const stopped = boot({ chats: [{ ...given(2, 1, "stopped", { pictures, updates }), gist: "" }] }).document;
    expect([read(stopped), tiles(stopped)]).toEqual([["Chat 2 | Two drafts. | day 0"], ["2 f_1", "2 f_2"]]);
  });

  it("says no step that says nothing, and keeps the room of a line once there was one", () => {
    const step = { kind: "tool", name: "odd" };
    const { document, state, draw } = boot({ chats: [row(1, 1), row(2, 1)], tasks: [task(1, "running", { step }), task(2, "running")] });
    const lines = () => [...document.querySelectorAll("#projectPageWorking .project-entry-line")].map((line) => [line.textContent, line.hidden]);
    expect(lines()).toEqual([["", true], ["running words", false]]);
    state.tasks = [task(1, "running", { step }), task(2, "running", { step })];
    draw();
    expect(lines()).toEqual([["", true], ["", false]]);
  });

  it("has two of those at work below a question", () => {
    const { document } = boot({ chats: [1, 2, 3, 4].map((number) => row(number, 1)), tasks: [task(1, "asking"), ...[2, 3, 4].map((number) => task(number, "running"))] });
    expect([document.querySelectorAll("#projectPageWorking > li").length, counts(document)]).toEqual([2, ["1 more"]]);
    document.getElementById("projectPageWork").click();
    expect(document.activeElement).toBe(document.getElementById("projectPageWorking").children[2].querySelector("button"));
  });

  it("keeps a queue apart from updates and offers only safe starts", async () => {
    const chats = [lead(1), given(2, 1), given(3, 1), ...Array.from({ length: 20 }, (_, i) => row(10 + i, 0))];
    const { window, state, document, draw, calls } = boot({ chats, tasks: [task(1, "queued"), task(2, "queued", { short: "easy" }), task(3, "queued", { short: "folder" })] });
    window.App.connectTasks.begin = vi.fn();
    window.App.computerLoad = { goEasy: vi.fn(async () => "") };
    window.App.inbox = { on: () => true, standing: () => ({ state: "" }) };
    draw();
    expect(document.querySelectorAll("#projectPageWaiting > li")).toHaveLength(3);
    const starts = document.querySelectorAll("#projectPageWaiting .project-entry-start:not([hidden])");
    expect(starts).toHaveLength(1);
    starts[0].click();
    expect(window.App.connectTasks.begin).toHaveBeenCalledWith(chat(2));
    expect(calls.onward).not.toHaveBeenCalled();
    const off = document.getElementById("projectPageEasy");
    expect(off.hidden).toBe(false);
    off.click();
    expect(window.App.computerLoad.goEasy).toHaveBeenCalledWith(MAC, false);
    state.tasks[1].state = "running";
    draw();
    expect([counts(document), off.hidden]).toEqual([["2 waiting"], true]);
    expect(document.querySelectorAll("#projectPageWorking > li")).toHaveLength(1);
    expect(starts[0].hidden).toBe(true);
    // The list stays open for the next one, though something works now.
    expect(document.querySelectorAll("#projectPageWaiting > li")).toHaveLength(2);
    expect(document.querySelectorAll("#projectPageWaiting .project-entry-start:not([hidden])")).toHaveLength(0);
    document.getElementById("projectPageChat").click();
    expect(calls.onward).toHaveBeenCalledWith(chat(1));
  });

  it.each([false, true])("opens every worker independently of the results, also after reading it (touch: %s)", touch => {
    const updates = Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, at: at(i), text: `Update ${i}`, pictures: [] }));
    const chats = [lead(1), given(2, 1, "running", { updates }), given(3, 1), given(4, 1), ...Array.from({ length: 15 }, (_, i) => given(5 + i, 24 + i))];
    const { window, document, calls, state, draw } = boot({ chats, tasks: [task(1, "running"), task(2, "running"), task(3, "queued"), task(4, "later"), task(5, "done")] });
    window.matchMedia = () => ({ matches: touch });
    const button = name => document.getElementById("projectPage" + name);
    expect(counts(document)).toEqual(["2 waiting", "15 done"]);
    const latest = [...button("Latest").children];
    expect(latest).toHaveLength(4);
    button("Wait").click();
    expect(button("Wait").getAttribute("aria-expanded")).toBe("true");
    expect(read(document).slice(0, 3)).toEqual(["~ Chat 2 | running words", "~ Chat 3 | queued words", "~ Chat 4 | later words"]);
    button("Done").click();
    expect(button("Waiting").hidden).toBe(true);
    expect(button("Finished").children).toHaveLength(3);
    button("All").click();
    expect(button("Finished").children).toHaveLength(15);
    expect(document.activeElement).toBe(button("Finished").children[3].querySelector("button"));
    expect(button("More").hidden).toBe(false);
    expect([...button("Latest").children]).toEqual(latest);
    state.tasks = [task(1, "done"), task(2, "done"), task(3, "running"), task(4, "later")];
    draw();
    expect(counts(document)).toEqual(["1 waiting", "16 done"]);
    expect(button("Finished").children).toHaveLength(16);
    button("More").click();
    expect(button("Latest").children.length).toBeGreaterThan(12);
    expect(document.activeElement).toBe(button("Latest").children[4].querySelector("button"));
    button("Finished").lastElementChild.querySelector("button").click();
    expect(calls.open.mock.lastCall[0]).toBe(chat(19));
    if (touch) expect(calls.open.mock.lastCall[1].fromProject()).toBe(true);
    expect(calls.onward).toHaveBeenLastCalledWith(chat(19));
    button("Done").click();
    expect(button("Done").getAttribute("aria-expanded")).toBe("false");
    expect(button("Finished").hidden).toBe(true);
    expect(button("More").hidden).toBe(true);
  });

  it("does not mistake stopped, failed or unknown workers for finished tasks or new notifications", () => {
    const { document } = boot({ chats: [lead(1), given(2, 1, "stopped"), given(3, 2, "failed"), given(4, 3, ""), given(5, 4)] });
    expect([says(document), counts(document)]).toEqual(["Nothing is working right now", ["1 done", "3 not finished"]]);
    expect(document.querySelectorAll("#projectPageAsks > *, .project-results .project-entry-sign:not([hidden])")).toHaveLength(0);
    document.getElementById("projectPageOther").click();
    expect([...document.querySelectorAll("#projectPageOthers .project-entry-words")].map(row => row.textContent)).toEqual(["Stopped", "Failed", "Status unknown"]);
  });

  it("finds earlier tasks on the project's computer across pages of unrelated chats", async () => {
    const { window, document, draw } = boot({ chats: [lead(1)] });
    let count = 0;
    window.App.connectChats = { keep() {}, dress: () => true, moreButton: () => null, awayNote: () => null, hasMore: device => device === MAC && count < 2, loadMore: vi.fn(async () => {
      count += 1;
      if (count === 2) {
        window.bookmarksData.push(given(2, 60));
        document.getElementById("bookmarksContainer").insertAdjacentHTML("beforeend", `<div class="bookmark" data-id="${chat(2)}"><p></p></div>`);
        window.App.chatList.sync();
      }
      return true;
    }) };
    draw();
    const older = document.getElementById("projectPageOlder");
    expect(older.hidden).toBe(false);
    older.click();
    await vi.waitFor(() => expect(older.hidden).toBe(true));
    expect(window.App.connectChats.loadMore.mock.calls).toEqual([[MAC], [MAC]]);
    expect(counts(document)).toEqual(["1 done"]);
  });

  it("says in one sentence how it stands", () => {
    const last = (hours) => says(boot({ chats: [lead(hours), given(2, hours + 1)] }).document);
    const now = (tasks, chats = tasks.map((one) => row(Number(one.title.slice(5)), 1))) => says(boot({ chats, tasks }).document);
    expect([now([], []), now([], [row(1, 1)])]).toEqual(["", ""]);
    expect([now([task(1, "running")]), now([task(1, "running"), task(2, "running"), task(3, "queued")]), now([task(1, "queued")])]).toEqual(["1 task is working", "2 tasks are working", "1 task is waiting to start"]);
    expect([now([task(1, "asking")]), now([task(1, "running"), task(2, "asking")]), now([task(1, "running"), task(2, "running"), task(3, "asking"), task(4, "failed")])])
      .toEqual(["1 task needs you", "1 task is working, 1 needs you", "2 tasks are working, 2 need you"]);
    expect([last(1), last(24), last(72), last(480)]).toEqual(["All done since 14:00", "All done since yesterday", "All done since Friday", "All done on December 8"]);
    expect(says(boot({ chats: [lead(1), given(2, 2)], tasks: [task(1, "running")] }).document)).toBe("The project chat is working");
  });

  // [what there is, English, German]
  const TIME = (days, hour) => new Date(2026, 11, 28 + days, hour).getTime();
  const later = (number, when, more = {}) => task(number, "later", { later: when, ...more });
  const parts = (count, state = "done") => Array.from({ length: count }, (_, i) => given(i + 2, 1, state));
  const AWAY = { online: false };
  it.each([
    ["one at work", { chats: [lead(2), ...parts(1)], tasks: [task(2, "running")] }, "1 task is working", "Eine Aufgabe arbeitet"],
    ["the project chat waits for those it gave away", { chats: [lead(2), ...parts(2)], tasks: [task(1, "running"), task(2, "running"), task(3, "running")] }, "2 tasks are working", "2 Aufgaben arbeiten"],
    ["the project chat alone", { chats: [lead(1), ...parts(1)], tasks: [task(1, "running")] }, "The project chat is working", "Der Projektchat arbeitet"],
    ["one at work, one asks", { chats: [lead(2), ...parts(2)], tasks: [task(2, "running"), task(3, "asking")] }, "1 task is working, 1 needs you", "Eine Aufgabe arbeitet, eine braucht dich"],
    ["one at work, one asks, one failed", { chats: [lead(2), ...parts(3)], tasks: [task(2, "running"), task(3, "asking"), task(4, "failed")] }, "1 task is working, 2 need you", "Eine Aufgabe arbeitet, 2 brauchen dich"],
    ["two at work, one asks", { chats: [lead(2), ...parts(3)], tasks: [task(2, "running"), task(3, "running"), task(4, "asking")] }, "2 tasks are working, 1 needs you", "2 Aufgaben arbeiten, eine braucht dich"],
    ["two at work, two ask", { chats: [lead(2), ...parts(4)], tasks: [2, 3, 4, 5].map((number) => task(number, number < 4 ? "running" : "asking")) }, "2 tasks are working, 2 need you", "2 Aufgaben arbeiten, 2 brauchen dich"],
    ["one asks, another waits", { chats: [lead(2), ...parts(2)], tasks: [task(2, "asking"), task(3, "queued")] }, "1 task needs you", "Eine Aufgabe braucht dich"],
    ["two ask", { chats: [lead(2), ...parts(2)], tasks: [task(2, "asking"), task(3, "asking")] }, "2 tasks need you", "2 Aufgaben brauchen dich"],
    ["the project chat asks", { chats: [lead(1), ...parts(1)], tasks: [task(1, "asking")] }, "The project chat needs you", "Der Projektchat braucht dich"],
    ["a task asks and the project chat works", { chats: [lead(1), ...parts(1)], tasks: [task(1, "running"), task(2, "asking")] }, "1 task needs you", "Eine Aufgabe braucht dich"],
    ["the project chat asks while a task works", { chats: [lead(1), ...parts(1)], tasks: [task(1, "asking"), task(2, "running")] }, "The project chat needs you", "Der Projektchat braucht dich"],
    ["one waits for room", { chats: [lead(2), ...parts(1)], tasks: [task(2, "queued")] }, "1 task is waiting to start", "Eine Aufgabe wartet auf ihren Start"],
    ["two wait for room", { chats: [lead(2), ...parts(2)], tasks: [task(2, "queued"), task(3, "queued")] }, "2 tasks are waiting to start", "2 Aufgaben warten auf ihren Start"],
    ["the project chat waits for room", { chats: [lead(1)], tasks: [task(1, "queued")] }, "The project chat is waiting", "Der Projektchat wartet"],
    ["the limit, today", { chats: [lead(2), ...parts(2)], tasks: [later(2, TIME(0, 18)), later(3, TIME(0, 17))] }, "Limit reached, continues at 17:00", "Limit erreicht, weiter geht es um 17:00"],
    ["the limit, tomorrow", { chats: [lead(2), ...parts(1)], tasks: [later(2, TIME(1, 9))] }, "Limit reached, continues tomorrow at 09:00", "Limit erreicht, weiter geht es morgen um 09:00"],
    ["the limit, in some days", { chats: [lead(2), ...parts(1)], tasks: [later(2, TIME(3, 9))] }, "Limit reached, continues on Thursday at 09:00", "Limit erreicht, weiter geht es am Donnerstag um 09:00"],
    ["the limit, nobody knows until when", { chats: [lead(2), ...parts(1, "later")] }, "Limit reached, continues by itself", "Limit erreicht, es geht von selbst weiter"],
    ["the limit and the queue", { chats: [lead(2), ...parts(2)], tasks: [later(2, TIME(0, 18)), task(3, "queued")] }, "2 tasks are waiting", "2 Aufgaben warten"],
    ["another plan takes over at once", { chats: [lead(2), ...parts(1)], tasks: [later(2, TIME(0, 18), { balance: "moves" })] }, "1 task is working", "Eine Aufgabe arbeitet"],
    ["all done", { chats: [lead(2), ...parts(2)] }, "All done since 14:00", "Alles fertig seit 14:00"],
    ["one was stopped", { chats: [lead(2), ...parts(1), given(3, 1, "stopped")] }, "Nothing is working right now", "Gerade läuft nichts"],
    ["the computer is off, all was done", { chats: [lead(2), ...parts(2)], device: AWAY }, "All done since 14:00", "Alles fertig seit 14:00"],
    ["the computer went off during the work", { chats: [lead(2), ...parts(2)], device: AWAY, tasks: [task(2, "running"), task(3, "queued")] }, "Mac isn’t reachable", "Mac ist nicht erreichbar"],
    ["the computer is off, one was at work", { chats: [lead(2), ...parts(1), given(3, 1, "running")], device: AWAY }, "Mac isn’t reachable", "Mac ist nicht erreichbar"],
    ["the computer is off, one had asked", { chats: [lead(2), ...parts(2)], device: AWAY, tasks: [task(2, "asking"), task(3, "running")] }, "1 task needs you", "Eine Aufgabe braucht dich"],
    ["the computer was off from the start and none of its chats came", { project: OWN, projects: [{ id: OWN, name: "Shop" }], placed: { [HEX(2)]: OWN }, device: AWAY }, "Mac isn’t reachable", "Mac ist nicht erreichbar"],
    ["its chats stand further down in the list of a computer that is on", { project: OWN, projects: [{ id: OWN, name: "Shop" }], placed: { [HEX(2)]: OWN } }, "", ""],
    ["one was at work and nothing can be asked", { chats: [lead(2), ...parts(1, "running")], status: "failed" }, "Mac isn’t reachable", "Mac ist nicht erreichbar"],
    ["one was stopped and nothing can be asked", { chats: [lead(2), ...parts(1, "stopped")], status: "failed" }, "Your computer isn’t reachable", "Dein Computer ist nicht erreichbar"],
  ])("says how it stands: %s", (_, shop, english, german) => {
    const said = ["en", "de"].map((lang) => says(boot({ ...shop, lang }).document));
    expect(said).toEqual([english, german]);
  });

  it.each([["queued", "waits"], ["later", "waits"], ["running", "works"], ["asking", "needs"], ["done", "works"]])("stands on its tile as on its page while the project chat waits for a task: %s", (state, tile) => {
    const { projects } = boot({ chats: [lead(1), given(2, 1, state)], tasks: [task(1, "running"), task(2, state, state === "later" ? { later: TIME(0, 18) } : {})] });
    expect(projects.stateOf(FOLDER)).toBe(tile);
  });

  it("does not call all done while the changes of a task wait, and leads to them with one click", () => {
    const { window, document, draw } = boot({ chats: [lead(2), given(2, 1, "done", { left: true }), given(3, 1.5)], lang: "de" });
    const openChanges = vi.fn(), buttons = () => [...document.querySelectorAll(".project-results .task-changes")];
    window.App.connectPanel = { openChanges };
    expect([says(document), buttons().map((node) => [node.textContent, node.getAttribute("aria-label")])]).toEqual(["Alles fertig, Änderungen warten", [["Änderungen warten", "Änderungen warten: Chat 2"]]]);
    buttons()[0].click();
    expect(openChanges).toHaveBeenCalledWith(chat(2));
    delete window.bookmarksData.find(({ id }) => id === chat(2)).task.left;
    draw();
    expect([says(document), buttons().length]).toEqual(["Alles fertig seit 14:00", 0]);
  });

  it("counts by the calendar when the clocks change", () => {
    const zone = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
    try {
      const { window, document, draw } = boot({ chats: [lead(1), given(2, 1)] });
      const said = (now, then) => { window.Date.now = () => new Date(now).getTime(); for (const meta of window.bookmarksData) meta.timestamp = new Date(then).toISOString(); draw(); return says(document); };
      // The night to Sunday, March 29 2026, has an hour less, the one to October 25 an hour more.
      expect([said("2026-03-30T09:00", "2026-03-28T23:30"), said("2026-03-30T09:00", "2026-03-29T00:30"), said("2026-10-26T09:00", "2026-10-25T00:30")])
        .toEqual(["All done since Saturday", "All done since yesterday", "All done since yesterday"]);
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
  });

  it("claims nothing before the computers have answered, and after a while that they are out of reach", async () => {
    const { window, document, state, draw } = boot({ chats: [lead(2), given(2, 1, "running")], status: "loading" });
    const standing = document.getElementById("projectPageStanding");
    // The line keeps its place.
    expect([standing.textContent, standing.hidden]).toEqual(["", false]);
    state.status = "ready";
    state.streams = false;
    window.Date.now = () => NOW + 9000;
    draw();
    expect(standing.textContent).toBe("");
    window.Date.now = () => NOW + 11000;
    draw();
    expect([standing.textContent, document.querySelector("#projectPageInner .spinner"), read(document)[0]]).toEqual(["Mac isn’t reachable", null, "~ Chat 2 | Waiting for Mac"]);
    state.streams = true;
    state.tasks = [task(2, "running")];
    draw();
    expect(standing.textContent).toBe("1 task is working");
  });

  it("calls nothing done where an answer broke off that has no words to say so", () => {
    const quiet = (options) => { const page = boot({ ...options, tasks: [] }); page.window.App.connectTasks.gist = (id) => (id === chat(2) ? "Done." : ""); page.draw(); return says(page.document); };
    // The project chat, and a chat of the folder without one.
    expect(quiet({ chats: [lead(1), given(2, 2)] })).toBe("Nothing is working right now");
    expect(quiet({ chats: [row(5, 1), given(2, 2)] })).toBe("Nothing is working right now");
    // One of the person's own that no computer has is only a chat.
    expect(quiet({ chats: [given(2, 2)] })).toBe("All done since 13:00");
  });

  it("marks the way to the project chat while its new answer has no place on the page", () => {
    const { document, state, draw } = boot({ chats: [lead(1), given(2, 1)], tasks: [task(1, "done", { gist: "I started it." }), task(2, "running")] });
    const way = document.getElementById("projectPageChat"), mark = () => [way.classList.contains("has-news"), way.getAttribute("aria-label")];
    expect([mark(), read(document)]).toEqual([[true, "Open project chat, new answer"], ["~ Chat 2 | running words"]]);
    state.tasks = [task(2, "running")];
    draw();
    expect(mark()).toEqual([false, "Open project chat"]);
    // Once all is over the answer stands on the page itself.
    state.tasks = [task(1, "done"), task(2, "done")];
    draw();
    expect(mark()[0]).toBe(false);
  });

  it("marks in the list of what is done what was not read yet", () => {
    const { document } = boot({ chats: [lead(3), given(2, 1), given(3, 2)], tasks: [task(2, "done")] });
    document.getElementById("projectPageDone").click();
    expect([...document.querySelectorAll("#projectPageFinished > li")].map((one) => [words(one, ".project-from-name"), Boolean(one.querySelector(".project-entry-sign:not([hidden])"))])).toEqual([["Chat 2", true], ["Chat 3", false]]);
  });

  it("goes on at the name of the project where the keyboard was on something that goes", () => {
    const { document, state, draw } = boot({ chats: [lead(2), given(2, 1), given(3, 1)], tasks: [task(2, "queued", { short: "easy" }), task(3, "running")] });
    const title = document.getElementById("projectPageTitle");
    document.getElementById("projectPageWait").click();
    const start = document.querySelector("#projectPageWaiting .project-entry-start");
    start.focus();
    // It works now, a line further up: the button is gone, the row is not.
    state.tasks[0].state = "running";
    draw();
    expect(document.activeElement.closest(".project-entry")?.querySelector(".project-from-name").textContent).toBe("Chat 2");
    const count = document.getElementById("projectPageDone");
    state.tasks = [task(3, "running")];
    draw();
    count.focus();
    state.tasks = [task(2, "running"), task(3, "running")];
    draw();
    expect([count.hidden, document.activeElement]).toEqual([true, title]);
  });

  it("keeps the reader's place by what stays, not by the counts that move", () => {
    const { window, document, state, draw } = boot({ chats: [lead(5), ...[2, 3, 4, 5].map((number) => given(number, number))], tasks: [task(2, "running")] });
    // Three parts below each other, all in sight, each row 100 high.
    const all = () => [...document.querySelectorAll("#projectPageInner :is(.project-ask, .project-entry, .project-counts, .project-more)")].filter((one) => !one.closest("[hidden]"));
    window.HTMLElement.prototype.getBoundingClientRect = function () { const top = all().indexOf(this) * 100; return { top, bottom: top + 100, height: 100, width: 300, left: 0, right: 300 }; };
    window.scrollBy = vi.fn();
    Object.defineProperty(window, "scrollY", { value: 200, configurable: true });
    // The newest is out of sight above.
    const rect = window.HTMLElement.prototype.getBoundingClientRect;
    window.HTMLElement.prototype.getBoundingClientRect = function () { const at = rect.call(this); return { ...at, top: at.top - 200, bottom: at.bottom - 200 }; };
    const first = document.querySelector("#projectPageLatest > li"), before = first.getBoundingClientRect().top;
    state.tasks = [];
    draw();
    const by = window.scrollBy.mock.calls[0]?.[1] || 0;
    expect(document.getElementById("projectPageTasks").previousElementSibling.id).toBe("projectPageRest");
    expect(first.getBoundingClientRect().top - by).toBe(before);
  });

  it("has three of those at work in sight, and the others behind their count", () => {
    const { document } = boot({ chats: [1, 2, 3, 4, 5].map((number) => row(number, 1)), tasks: [1, 2, 3, 4, 5].map((number) => task(number, "running")) });
    expect([read(document).length, counts(document)]).toEqual([3, ["2 more"]]);
    document.getElementById("projectPageWork").click();
    expect([read(document).length, counts(document), document.querySelector(".project-counts").hidden]).toEqual([5, [], true]);
    expect(document.activeElement).toBe(document.getElementById("projectPageWorking").children[3].querySelector("button"));
  });

  it("has the counts below the results once nothing works or waits, but not from under a hand", () => {
    const { document, state, draw } = boot({ chats: [given(1, 1), given(2, 2), given(3, 3)], tasks: [task(1, "running")] });
    const parts = () => [...document.querySelectorAll("#projectPageInner > section")].map((part) => part.id.slice(11));
    expect(parts()).toEqual(["News", "Tasks", "Rest"]);
    document.getElementById("projectPageDone").focus();
    state.tasks = [];
    draw();
    expect(parts()).toEqual(["News", "Tasks", "Rest"]);
    document.activeElement.blur();
    draw();
    expect(parts()).toEqual(["News", "Rest", "Tasks"]);
  });

  it("has no part without content", () => {
    const { document } = boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] });
    expect(document.querySelectorAll("#projectPageInner > section:not([hidden]), #projectPageStanding:not([hidden]), #projectPageAsks > *")).toHaveLength(0);
  });

  it("has no clock at what only waits", () => {
    const { document } = boot({ chats: [row(1, 1), row(2, 1)], tasks: [task(1, "later"), task(2, "queued")] });
    expect(read(document)).toEqual(["~ Chat 2 | queued words", "~ Chat 1 | later words"]);
  });

  it("lets a question be answered right there, and leads to its chat by its words", () => {
    const { document, state, calls, draw } = boot({ chats: [row(1, 1), row(2, 1)], tasks: [task(1, "asking", { asks: "Keep the old prices?", ask: "a1", request: "r1" }), task(2, "asking", { asks: "Run npm test?", ask: "a2", request: "r2", ready: "is-command" })] });
    // Until its computer has said what can be answered, it stands there in words.
    expect(read(document)).toEqual(["? Chat 1 | Keep the old prices?", "? Chat 2 | Run npm test?"]);
    expect(calls.follow.mock.calls).toEqual([[chat(1)], [chat(2)]]);
    state.tasks[0].ready = "is-question";
    draw();
    // The question itself leads to the chat.
    expect(document.querySelector(".project-ask-way").textContent).toBe("Keep the old prices?");
    document.querySelector(".project-ask-way").click();
    expect(calls.onward).toHaveBeenLastCalledWith(chat(1));
    // The keyboard goes on at the top once a choice was pressed.
    expect(calls.focus).toBe(document.getElementById("projectPageTitle"));
    // Answered here, it is at work again before the computer says so, and it does not come back on its way out.
    expect(calls.follow).toHaveBeenCalledTimes(2);
    calls.told.answered("a2");
    draw();
    expect([read(document), calls.closed.mock.calls.length]).toEqual([["? Chat 1 | Keep the old prices?", "~ Chat 2"], 1]);
    expect(says(document)).toBe("1 task is working, 1 needs you");
    // The next question of the same chat is another one.
    Object.assign(state.tasks[1], { ask: "a3", asks: "Run it again?", ready: "" });
    draw();
    expect(read(document)).toEqual(["? Chat 1 | Keep the old prices?", "? Chat 2 | Run it again?"]);
  });

  it("does not say that the project chat works while it only waits for its tasks, nor that it is done", () => {
    const { document, state, draw, calls } = boot({ chats: [lead(1), given(2, 1, "running"), given(3, 1)], tasks: [task(1, "running"), task(2, "running"), task(3, "done", { gist: "The cart shows the costs." })] });
    const signs = () => [...document.querySelectorAll(".project-results .project-entry-sign:not([hidden])")].length;
    expect(read(document)).toEqual(["~ Chat 2 | running words", "Chat 3 | The cart shows the costs. | day 0"]);
    // What it said meanwhile is not the end of it.
    state.tasks = [task(1, "done", { gist: "I started two." }), ...state.tasks.slice(1)];
    draw();
    expect([read(document).length, signs()]).toEqual([2, 1]);
    state.tasks = [task(1, "done", { gist: "The shop is ready." }), task(2, "done"), task(3, "done")];
    draw();
    expect([read(document)[0], signs()]).toEqual(["Project chat | The shop is ready.", 3]);
    document.querySelector(".project-entry-open").click();
    expect(calls.onward).toHaveBeenCalledWith(chat(1));
  });

  it("calls nothing done that was stopped, but what was done before", () => {
    const [early, late] = [{ timestamp: at(3) }, { timestamp: at(1) }];
    const { document, state, draw, window, projects } = boot({ chats: [lead(2), given(2, 0, "done", early), given(3, 0, "stopped", late)],
      tasks: [task(1, "done", { gist: "I started two chats." }), task(2, "done", { gist: "The cart shows the costs." })] });
    const done = () => [...document.querySelectorAll('.project-results > [data-state="done"]')].map((node) => words(node, ".project-from-name"));
    expect([done(), projects.stateOf(FOLDER)]).toEqual([["Chat 2"], ""]);
    // It goes on, and says how it went.
    window.bookmarksData[0].timestamp = at(0);
    state.tasks = [task(1, "done", { gist: "Both are ready." }), task(2, "done")];
    draw();
    expect([done(), projects.stateOf(FOLDER)]).toEqual([["Project chat", "Chat 2"], "done"]);
  });

  it("asks once what a task asks, also while its project chat rests", () => {
    const { document, state, draw } = boot({ chats: [lead(1), given(2, 1, "asking")], tasks: [task(2, "asking", { asks: "Keep the old prices?" })] });
    expect(read(document)).toEqual(["? Chat 2 | Keep the old prices?"]);
    state.tasks = [task(1, "done"), ...state.tasks];
    draw();
    expect(read(document)).toEqual(["? Chat 2 | Keep the old prices?"]);
  });

  it("puts the last word above what it is about, also where the entry of its chat is older", () => {
    const { document, state, draw } = boot({ chats: [lead(3), given(2, 1, "done")] });
    expect(read(document)[0]).toMatch(/^Chat 2/);
    state.ends = { [chat(1)]: NOW };
    draw();
    expect(read(document)[0]).toMatch(/^Project chat/);
  });

  it("shows the newest result and four before it, and all of them when asked", () => {
    const { document } = boot({ chats: Array.from({ length: 34 }, (_, number) => row(number + 1, 48 + number)) });
    const more = document.getElementById("projectPageMore");
    expect([read(document).length, more.hidden]).toEqual([5, false]);
    more.click();
    expect([read(document).length, more.hidden]).toEqual([34, true]);
  });

  describe("what one can do with a result", () => {
    // What the list does with a settled chat (firebase.js settleBookmarks).
    function settling(page, may = () => true) {
      const { window, document } = page;
      window.App.bookmarkUi = { canSettle: vi.fn(may), settleChats: vi.fn((ids) => {
        window.bookmarksData = window.bookmarksData.filter((meta) => !ids.includes(meta.id));
        ids.forEach((id) => document.querySelector(`#bookmarksContainer [data-id="${id}"]`).remove());
        window.App.chatList.sync();
      }) };
      page.draw();
      return page;
    }
    const check = (document, name) => [...document.querySelectorAll(".project-entry")].find((node) => words(node, ".project-from-name") === name)?.querySelector(".project-entry-settle");

    it("settles what is over, but not the project chat, what works or what only has news", () => {
      const news = { updates: [{ text: "Half way", at: at(1), pictures: [] }] };
      const { document } = settling(boot({ chats: [lead(1), row(2, 2), given(3, 3), given(4, 1, "running", news), row(5, 5)], tasks: [task(4, "running")] }), (id) => id !== chat(5));
      document.getElementById("projectPageDone").click();
      const has = [...document.querySelectorAll(".project-entry")].map((node) => [words(node, ".project-from-name"), Boolean(node.querySelector(".project-entry-settle"))]);
      expect(has.filter(([, may]) => may)).toEqual([["Chat 3", true], ["Chat 2", true], ["Chat 3", true]]);
      expect(check(document, "Chat 2").getAttribute("aria-label")).toBe("Settle Chat 2");
    });

    it("takes the row away and hears no second click before the next row stands there", () => {
      const page = settling(boot({ chats: [row(1, 1), row(2, 2), row(3, 3)] })), { window, document, calls } = page;
      const press = (node, clientY = 100) => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: 50, clientY }));
      press(check(document, "Chat 1"));
      page.draw();
      expect(read(document).map((line) => line.slice(0, 6))).toEqual(["Chat 2", "Chat 3"]);
      press(check(document, "Chat 2"));
      press(document.querySelector("#projectPageNewest .project-entry-open"));
      expect([window.App.bookmarkUi.settleChats.mock.calls, calls.open.mock.calls.some(([id]) => id === chat(2))]).toEqual([[[[chat(1)], { stay: true }]], false]);
      // Whoever goes on to another row means it.
      press(check(document, "Chat 3"), 260);
      expect(window.App.bookmarkUi.settleChats.mock.calls.at(-1)[0]).toEqual([chat(3)]);
    });

    it("goes on with the keyboard at the next check, and at the one before after the last", () => {
      const page = settling(boot({ chats: [lead(9), given(2, 1), given(3, 2), given(4, 3)] })), { document } = page;
      for (const [name, next] of [["Chat 3", "Chat 4"], ["Chat 4", "Chat 2"]]) {
        check(document, name).focus();
        check(document, name).click();
        page.draw();
        expect(document.activeElement).toBe(check(document, next));
      }
      check(document, "Chat 2").click();
      page.draw();
      expect(document.activeElement).toBe(document.getElementById("projectPageTitle"));
    });

    function reacting(options) {
      const page = boot(options), { window } = page;
      const pill = vi.fn((was, spec) => Object.assign(was || window.document.createElement("button"), { spec }));
      Object.assign(window.App, { reactions: { quoteOf: (text) => text }, reactionBar: { pill }, agentChat: { ...window.App.agentChat, tell: vi.fn(async () => true) } });
      page.draw();
      return { ...page, pills: () => [...window.document.querySelectorAll(".project-entry")].filter((node) => node.dataset.ways !== "0").map((node) => [words(node, ".project-from-name"), node.querySelector(".project-entry-ways > button").spec]) };
    }

    it("takes a reaction to the newest result alone, which goes to its own chat", async () => {
      const { window, calls, pills } = reacting({ chats: [lead(5), row(2, 1), row(3, 2)] });
      const [[name, spec], ...others] = pills();
      expect([name, spec.turnId, others]).toEqual(["Chat 2", `${chat(2)} Gist 2`, []]);
      expect(await spec.tell("Again")).toBe(true);
      expect([calls.open.mock.lastCall[0], window.App.agentChat.tell.mock.calls]).toEqual([chat(2), [["Again"]]]);
    });

    it("sends no reaction into another chat, and offers none where nobody would hear it", async () => {
      const page = reacting({ chats: [row(2, 1)], comes: (id) => id !== chat(2) });
      expect(await page.pills()[0][1].tell("Again")).toBe(false);
      expect(page.window.App.agentChat.tell).not.toHaveBeenCalled();
      expect(reacting({ chats: [row(2, 1)], device: { online: false } }).pills()).toEqual([]);
    });
  });

  it("moves a chat along as its answer goes on", async () => {
    const { document, state } = boot({ chats: [row(1, 1)], tasks: [task(1, "running")] });
    expect(read(document)).toEqual(["~ Chat 1 | running words"]);
    state.tasks = [task(1, "done", { gist: "Ready." })];
    state.changed({});
    await vi.waitFor(() => expect(read(document)).toEqual(["Chat 1 | Ready."]));
  });

  it("lays the project chat behind it, which nobody asked for", async () => {
    const { calls, draw, state, field } = boot({ chats: [lead(1), row(2, 1)], tasks: [task(1, "asking"), task(2, "running")] });
    expect(calls.open.mock.calls).toEqual([[chat(1), { quiet: true, unasked: true }]]);
    await vi.waitFor(() => expect(field()).toBe(true));
    state.tasks = [];
    draw();
    expect(calls.open).toHaveBeenCalledTimes(1);
  });

  it("has no field while the chat behind it is not the project's", async () => {
    let come;
    const { state, calls, draw, said, field, window } = boot({ chats: [row(1, 1, { coordinates: true })], before: "x", view: { opening: "x" }, comes: () => new Promise((resolve) => { come = resolve; }) });
    // Another chat still loads: any choice comes first.
    expect([calls.open.mock.calls.length, field()]).toEqual([0, false]);
    state.view.opening = "";
    said("opening-failed");
    await vi.waitFor(() => expect(calls.open).toHaveBeenCalledOnce());
    expect([field(), window.App.projectPage.show(), calls.onward.mock.calls.length]).toEqual([false, false, 0]);
    // It is on a computer that is away and was never opened here: asked for once.
    come(false);
    await new Promise((resolve) => setTimeout(resolve, 40));
    draw();
    expect([calls.open.mock.calls.length, field()]).toEqual([1, false]);
  });

  it("asks again for a chat that something else came before", async () => {
    let there;
    const { calls, field } = boot({ chats: [row(1, 1, { coordinates: true })], comes: () => { const now = there; there = true; return now; } });
    await vi.waitFor(() => expect([calls.open.mock.calls.length, field()]).toEqual([2, true]));
  });

  it("gets another chat behind it when the one there is taken away", async () => {
    const { state, calls, draw, field } = boot({ chats: [row(1, 1, { coordinates: true })] });
    await vi.waitFor(() => expect(field()).toBe(true));
    Object.assign(state.view, { shown: "", intent: 1 });
    draw();
    expect([calls.open.mock.calls.length, field()]).toEqual([2, false]);
    await vi.waitFor(() => expect(field()).toBe(true));
  });

  it("waits until the computers have answered before it begins a new chat", () => {
    const { state, calls, draw, field, projects } = boot({ chats: [row(1, 1)], status: "loading", device: { coordinates: false }, next: COORDINATES });
    expect([calls.start.mock.calls.length, field()]).toEqual([0, false]);
    state.status = "ready";
    draw();
    expect([calls.start.mock.calls.length, projects.leads(), field()]).toEqual([1, false, true]);
    // The computer is there only now: the chat becomes the project chat.
    state.devices[0].coordinates = true;
    draw();
    expect([calls.start.mock.calls.length, projects.leads(), field()]).toEqual([2, true, true]);
    draw();
    expect(calls.start).toHaveBeenCalledTimes(2);
  });

  it("changes no setting by being looked at", () => {
    const { calls, projects } = boot({ chats: [row(1, 1)] });
    expect(calls.start.mock.calls.map(([, options]) => options)).toEqual([{ only: true }]);
    // And nothing there offers another folder than the project's.
    expect(projects.fixes()).toBe(true);
    // One of the person's own goes on where its newest chat works.
    const own = boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }], chats: [row(1, 1)], placed: { [HEX(1)]: OWN } });
    return vi.waitFor(() => expect(own.calls.pick.mock.calls).toEqual([[MAC, { only: true }]]));
  });

  it("leaves a temporary chat alone, which would be over", () => {
    const { calls, field } = boot({ chats: [row(1, 1)], temporary: { current: () => ({ token: "t" }) } });
    expect([calls.start.mock.calls.length, field()]).toEqual([0, false]);
  });

  it("knows the chat it was opened from until somebody chooses another one or writes", async () => {
    const one = boot({ chats: [row(1, 1, { coordinates: true })], before: "x" });
    const page = one.window.App.projectPage;
    await vi.waitFor(() => expect(one.field()).toBe(true));
    expect(page.before()).toBe("x");
    page.show();
    expect(page.before()).toBeNull();
    const two = boot({ chats: [row(1, 1)], before: "x" });
    expect(two.window.App.projectPage.before()).toBe("x");
    two.state.view.intent += 1;
    expect(two.window.App.projectPage.before()).toBeNull();
    // It stood there already.
    expect(boot({ chats: [row(1, 1, { coordinates: true })], before: chat(1) }).window.App.projectPage.before()).toBeNull();
  });

  it("takes its new chat along when it is left without a word", () => {
    const { document, projects, changed } = boot({ chats: [row(1, 1)], next: COORDINATES });
    expect(projects.leads()).toBe(true);
    document.getElementById("projectPage").hidden = true;
    changed("");
    expect([projects.leads(), document.body.classList.contains("project-armed")]).toEqual([false, false]);
  });

  it("does not put another chat below words that are being written", () => {
    const { window, document, calls, draw, projects } = boot({ chats: [row(1, 1), row(2, 2)], next: COORDINATES });
    expect(calls.start).toHaveBeenCalledOnce();
    expect(projects.leads()).toBe(true);
    const field = document.getElementById("questionInput");
    field.value = "Three things";
    window.bookmarksData[0].coordinates = true;
    window.App.chatList.sync();
    draw();
    expect(calls.open).not.toHaveBeenCalled();
    // There is one by now, and one is enough.
    expect(projects.leads()).toBe(false);
    field.value = "";
    draw();
    expect(calls.open).toHaveBeenCalledOnce();
  });

  it("does not take the words of the chat before for some of its own", async () => {
    const { document, calls, draw, window } = boot({ chats: [row(1, 1)], status: "loading" });
    document.getElementById("questionInput").value = "Written elsewhere";
    window.App.connect.status = () => "ready";
    draw();
    window.bookmarksData[0].coordinates = true;
    window.App.chatList.sync();
    draw();
    expect(calls.open).toHaveBeenCalledOnce();
  });

  it("is its name and the field while nothing is in it", async () => {
    const { document, projects, field } = boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] });
    await vi.waitFor(() => expect(field()).toBe(true));
    expect([read(document), document.getElementById("projectPageTitle").textContent, projects.armed()]).toEqual([[], "Shop", OWN]);
  });

  it("takes the message of its field into the chat behind it", async () => {
    const { window, calls, field } = boot({ chats: [row(1, 1, { coordinates: true })] });
    await vi.waitFor(() => expect(field()).toBe(true));
    expect(window.App.projectPage.show()).toBe(true);
    expect(calls.onward.mock.calls).toEqual([[chat(1)]]);
  });

  it("lets the words go up from the field to where they stand in the chat, and nothing of a start screen show between", async () => {
    const { window, document, field } = boot({ chats: [row(1, 1, { coordinates: true })] });
    await vi.waitFor(() => expect(field()).toBe(true));
    const place = (node, top) => { node.getBoundingClientRect = () => ({ top, bottom: top + 40, height: 40 }); };
    const runs = [], input = document.getElementById("questionInput");
    window.Element.prototype.animate = function animate(frames) { if (this.className === "thread-ask-bubble") runs.push([this.textContent, frames[0].translate]); return { finished: Promise.resolve(), cancel() {} }; };
    document.body.insertAdjacentHTML("beforeend", '<div id="threadAsk"><div class="thread-ask-bubble">The order before</div></div>');
    const bubble = document.querySelector(".thread-ask-bubble");
    place(input, 700);
    place(bubble, 80);
    input.value = "Do the rest, too";
    window.App.projectPage.show();
    expect(document.body.classList.contains("is-project-sending")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runs).toEqual([]);
    bubble.textContent = "Do the rest, too";
    await vi.waitFor(() => expect(runs).toEqual([["Do the rest, too", "0 620px"]]));
    await vi.waitFor(() => expect(document.body.classList.contains("is-project-sending")).toBe(false));
  });

  it("has its name written anew in its head", async () => {
    const { document } = boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] });
    menu(document);
    pick(document, "Rename");
    const field = document.querySelector(".project-head > input");
    expect(field.value).toBe("Shop");
    field.value = "Store";
    field.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(document.querySelector(".project-head > input")).toBe(null);
    await vi.waitFor(() => expect(document.getElementById("projectPageTitle").textContent).toBe("Store"));
  });

  it("has the rest in its menu: where the folder lies, a new chat, and stopping all while something goes on", () => {
    const { document, state, draw } = boot({ chats: [row(1, 1)], tasks: [task(1, "queued")] });
    // The instructions of a folder are the computer's.
    expect(menu(document)).toEqual(["Mac · ~/dev/shop", "Pin to sidebar", "Stop all", "Hide project"]);
    document.getElementById("projectPageMenu").click();
    expect(document.querySelector(".bookmark-menu")).toBeNull();
    state.tasks = [];
    draw();
    expect(menu(document)).toEqual(["Mac · ~/dev/shop", "Pin to sidebar", "Hide project"]);
    // Where the field goes on with the project chat, a new one is something else.
    expect(menu(boot({ chats: [lead(1)] }).document)).toEqual(["Mac · ~/dev/shop", "Pin to sidebar", "New chat", "Hide project"]);
    expect(menu(boot({ chats: [row(1, 1)], tasks: [task(1, "later")] }).document)).toContain("Stop all");
    expect(menu(boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] }).document)).toEqual(["Pin to sidebar", "Rename", "Instructions", "Delete project"]);
  });

  it("stops the whole project where the computer knows how, and what runs on this page with it", () => {
    const { document, calls } = boot({ chats: [row(1, 1, { coordinates: true }), row(2, 2), row(3, 50)], tasks: [task(1, "done"), task(2, "running", { run: "r1" })] });
    menu(document);
    pick(document, "Stop all");
    // Also those that are quiet: a message to one can be on its way.
    expect(calls.request.mock.calls).toEqual([["POST", `/connect/d/${MAC}/chats/stop`, { chats: [1, 2, 3].map(HEX) }]]);
    expect(calls.stop.mock.calls).toEqual([[chat(2)]]);
  });

  it("stops more than a computer takes at once in several requests, the project chat first", async () => {
    const { document, calls } = boot({ chats: [...Array.from({ length: 449 }, (_, i) => row(i + 2, 1)), lead(3)], tasks: [task(2, "running")] });
    menu(document);
    pick(document, "Stop all");
    await vi.waitFor(() => expect(calls.request).toHaveBeenCalledTimes(3));
    const sent = calls.request.mock.calls.map(([, , { chats }]) => chats);
    expect([sent.map((chats) => chats.length), sent[0][0], new Set(sent.flat()).size]).toEqual([[200, 200, 50], HEX(1), 450]);
  });

  it("stops them one by one at an older program", () => {
    const { document, calls } = boot({ device: { coordinates: false }, chats: [row(1, 1), row(2, 2), row(3, 3)], tasks: [task(1, "queued"), task(2, "asking"), task(3, "later")] });
    menu(document);
    pick(document, "Stop all");
    expect(calls.request).not.toHaveBeenCalled();
    expect(calls.stop.mock.calls.map(([id]) => id)).toEqual([chat(1), chat(2)]);
    expect(calls.drop.mock.calls).toEqual([[chat(3)]]);
  });

  it("says so when the project is gone, and nothing before that is known", () => {
    const { window, document, draw } = boot({ project: `${MAC}/${"0".repeat(12)}`, chats: [row(1, 1)] });
    expect(document.getElementById("projectPageEmpty").textContent).toBe("This project isn’t here anymore.");
    window.App.connect.status = () => "loading";
    draw();
    expect(document.getElementById("projectPageEmpty").hidden).toBe(true);
    expect(document.getElementById("projectPageInner").hidden).toBe(true);
  });

  it("does not call a project gone whose computer is away", () => {
    const { document } = boot({ project: `${MAC}/${"0".repeat(12)}`, device: { online: false } });
    expect(document.getElementById("projectPageEmpty").textContent).toBe("This project appears once Mac is reachable.");
  });

  it("leads to all projects when it is taken away, and back when that is undone", () => {
    const { document, window, calls, projects } = boot({ project: OWN, projects: [{ id: OWN, name: "Shop" }] });
    let undo;
    window.App.undoNotice = { show: (options) => { undo = options.onAction; return null; } };
    menu(document);
    pick(document, "Delete project");
    expect([calls.back.mock.calls, projects.all()]).toEqual([[[{ anew: false }]], []]);
    undo();
    expect([calls.page.mock.lastCall[0], projects.all().length]).toEqual([OWN, 1]);
  });

  it("follows no question for longer than somebody may come back to it", () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { document, calls, draw, changed } = boot({ chats: [row(1, 1)], tasks: [task(1, "asking", { asks: "Run npm test?", ask: "a1", request: "r1", ready: "is-command" })] });
    const page = document.getElementById("projectPage");
    page.hidden = true;
    changed("projects");
    vi.advanceTimersByTime(59000);
    expect(calls.closed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(calls.closed).toHaveBeenCalledTimes(1);
    page.hidden = false;
    draw();
    expect([calls.follow.mock.calls.length, read(document)]).toEqual([2, ["? Chat 1 | Run npm test?"]]);
  });

  it("keeps no row of an account that signed out", () => {
    const { window, document, draw } = boot({ chats: [row(1, 1), row(2, 1)], tasks: [task(2, "running")] });
    expect(read(document)).toHaveLength(2);
    window.__consensioAuthState = { known: true, uid: "" };
    window.bookmarksData = [];
    document.querySelectorAll("#bookmarksContainer .bookmark").forEach((node) => node.remove());
    window.App.chatProjects.reset();
    window.App.chatList.sync();
    draw();
    expect(document.querySelectorAll("#projectPage :is(.project-entry, .project-ask)")).toHaveLength(0);
    expect(document.getElementById("projectPageInner").hidden).toBe(true);
  });
});

describe("the project chat", () => {
  const next = COORDINATES;

  it("is the next message of the new chat below the list, and of no other one", () => {
    const { window, document, calls, projects, state } = boot({ next, chats: [row(1, 1)] });
    expect(calls.start).toHaveBeenCalledOnce();
    expect([projects.leads(), projects.armed(), document.getElementById("heroProjectName").textContent]).toEqual([true, null, "shop"]);
    // Another model or no folder: an ordinary chat of the project.
    state.next = { ...next, access: "own", id: "" };
    expect(projects.leads()).toBe(false);
    state.next = next;
    expect(projects.leads()).toBe(true);
    window.dispatchEvent(new window.CustomEvent("consensio:run-registry-change", { detail: { type: "visible" } }));
    expect([projects.leads(), document.body.classList.contains("project-armed")]).toEqual([false, false]);
  });

  it("begins only where a computer that knows of them is there", () => {
    for (const device of [{ coordinates: false }, { online: false }]) expect(boot({ next, device, chats: [row(1, 1)] }).projects.leads()).toBe(false);
  });

  it("of the person's own project begins where a chat of it has a folder, and is an ordinary one without", async () => {
    const own = { project: OWN, projects: [{ id: OWN, name: "Shop" }] };
    const one = boot({ ...own, next: { ...next, id: "", access: "own" } });
    // Its older chats first: one of them may be the project chat.
    expect(one.calls.blank).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(one.field()).toBe(true));
    // Not in the folder that was picked last for something else.
    expect([one.calls.blank.mock.calls.length, one.projects.armed(), one.projects.leads()]).toEqual([1, OWN, false]);
    // Nothing has to be chosen before its message goes out.
    expect(one.window.App.projectPage.show()).toBe(true);
  });

  it("is over with the next new chat", () => {
    const { projects } = boot({ next, chats: [row(1, 1)] });
    expect(projects.leads()).toBe(true);
    projects.newChat(FOLDER);
    expect(projects.leads()).toBe(false);
  });
});

describe("a new project", () => {
  const start = (more = {}) => boot({ project: "", ...more });

  it("has the start's field, a project that of a chat, whichever chat is behind it", () => {
    const inline = ({ document }) => document.body.classList.contains("is-project-field");
    expect(inline(start())).toBe(false);
    const one = boot({ next: COORDINATES, chats: [row(1, 1)] });
    expect([one.field(), inline(one)]).toEqual([true, true]);
    one.document.getElementById("projectPage").hidden = true;
    one.window.App.projectPage.gone();
    expect(inline(one)).toBe(false);
  });

  it("is a heading, a sentence and the field, and nothing of another project", () => {
    const { document, field, calls } = start({ before: "x" });
    const shown = ["projectPageStart", "projectPageInner", "projectPageEmpty", "projectPageMenu"].filter((id) => !document.getElementById(id).hidden);
    expect([shown, field(), document.body.classList.contains("is-project-new")]).toEqual([["projectPageStart"], true, true]);
    expect(document.getElementById("projectPageStart").textContent.replace(/\s+/g, " ").trim()).toBe("New project Just write what you have in mind.");
    // It begins in no folder until one is chosen.
    expect(calls.blank).toHaveBeenCalledTimes(1);
  });

  it("is made of its first message, and its address is that of the project from there on", () => {
    const { window, document, projects, calls } = start();
    document.getElementById("questionInput").value = "Plan three days in Lisbon";
    expect(window.App.projectPage.show()).toBe(true);
    const made = projects.armed();
    expect([projects.nameOf(made), decodeURIComponent(window.location.hash.slice(1))]).toEqual(["Plan three days in Lisbon", made]);
    expect(calls.onward).toHaveBeenCalledWith("");
  });

  it("begins once more where its message did not go out", async () => {
    const { window, document, projects, draw, changed } = start();
    await projects.renew([], { placed: {} });
    document.getElementById("questionInput").value = "Plan three days in Lisbon";
    window.App.projectPage.show();
    projects.disarm();
    changed("project");
    draw();
    expect([projects.all(), window.location.hash, document.getElementById("projectPageEmpty").hidden, document.getElementById("projectPageStart").hidden]).toEqual([[], "", true, false]);
  });

  it("is called as its chat by a file without words", () => {
    const { window, projects } = start();
    window.App.attachments = { messageText: () => "report.pdf" };
    window.App.projectPage.show();
    expect(projects.nameOf(projects.armed())).toBe("report.pdf");
  });

  it("is a project of its own where a folder was chosen, and its chat hands out tasks in that folder", () => {
    const { window, document, projects } = start({ chats: [row(1, 1)], next: COORDINATES });
    document.getElementById("questionInput").value = "Get the shop ready";
    window.App.projectPage.show();
    const made = projects.armed();
    expect([projects.nameOf(made), decodeURIComponent(window.location.hash.slice(1)), projects.leads()]).toEqual(["Get the shop ready", made, true]);
    projects.disarm();
    expect(projects.leads()).toBe(false);
  });

  it("asks a guest to sign in first, and leaves nothing behind when it is left without a word", () => {
    const guest = start();
    guest.window.auth.currentUser = null;
    guest.window.App.composerInvite = { forProject: vi.fn() };
    guest.document.getElementById("questionInput").value = "Plan three days in Lisbon";
    guest.window.App.projectPage.show();
    expect([guest.projects.all(), guest.window.App.composerInvite.forProject.mock.calls.length]).toEqual([[], 1]);
    const { document, projects, changed } = start();
    document.getElementById("projectPage").hidden = true;
    changed("projects");
    expect([projects.all(), projects.fixes(), document.body.classList.contains("is-project-new")]).toEqual([[], false, false]);
  });
});

it("lists project setup commands and revokes just the selected permission", async () => {
  const { window: { App }, document } = boot({ chats: [lead(1)] });
  App.connectAccess.of = () => ({ setups: true });
  App.connectAccess.ready = vi.fn(async () => true);
  App.connect.ask = vi.fn(async (_, __, ___, { remove }) => ({ setups: [{ id: "c1", command: "npm ci" }, { id: "c2", command: "make" }].filter(one => one.id !== remove) }));
  expect(menu(document)).toContain("Setup commands");
  pick(document, "Setup commands");
  await vi.waitFor(() => expect(document.querySelector(".bookmark-menu").textContent).toContain("npm ci"));
  document.querySelector(".bookmark-menu button").click();
  await vi.waitFor(() => expect(App.connect.ask).toHaveBeenLastCalledWith(MAC, "POST", "/access/folders/" + FOLDER.slice(17) + "/setups", { remove: "c1" }, { sign: true }));
  await vi.waitFor(() => expect(document.querySelector(".bookmark-menu").textContent).not.toContain("npm ci"));
  expect(document.querySelector(".bookmark-menu").textContent).toContain("make");
});
