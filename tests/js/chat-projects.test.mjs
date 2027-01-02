/**
 * Projects beside the chat list (static/js/chat-projects.js with chat-list.js)
 * and the menu of one (project-menu.js).
 *
 * The chats of a project are not in the list, and the entry Projects says how
 * they stand; a chat naming a
 * project the account does not have is an ordinary chat; a move is optimistic
 * and goes back when the server refuses it; a project begins with the first
 * message of its first chat and leaves nothing behind without one.
 */

import { describe, expect, it, vi } from "vitest";

import { expectWordSelection, pressKey } from "./helpers/composition.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = new Date(2026, 10, 19, 15, 0).getTime();
const DAY = 864e5;
const ago = (days) => new Date(NOW - days * DAY).toISOString();

async function boot(bookmarks, { projects = [] } = {}) {
  const { window, document } = loadScripts(["static/js/app-core.js", "static/js/popover.js", "static/js/chat-list.js", "static/js/chat-projects.js", "static/js/sidebar-pins.js", "static/js/project-menu.js", "static/js/chat-about.js"], {
    body: `<button id="newRunButton"></button><button id="sidebarProjects" hidden><span class="sidebar-tasks-sign"></span></button><ul id="sidebarPins" hidden></ul><div class="project-head"><h1 id="projectPageTitle" tabindex="-1">Thesis</h1></div><button id="projectPageMenu"></button><input id="chatSearch" value=""><div id="bookmarksContainer">${bookmarks
      .map((meta) => `<div class="bookmark" data-id="${meta.id}"><p>${meta.id}</p><button class="bookmark-menu-button"></button></div>`)
      .join("")}<button id="bookmarksLoadMore"></button></div>`,
    before(win) {
      win.bookmarksData = bookmarks;
      win.Date.now = () => NOW;
    },
  });
  if (document.readyState === "loading") {
    await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  }
  const chatProjects = window.App.chatProjects;
  window.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ bookmarks: [] }) }));
  await chatProjects.adopt(projects);
  window.App.chatList.sync();
  return { window, document, chatProjects };
}

// What a reader sees, top to bottom: rows by id, headings and buttons by their words.
function layout(document) {
  return Array.from(document.getElementById("bookmarksContainer").children)
    .filter((node) => !node.hidden && node.style.display !== "none" && !node.classList.contains("is-folded"))
    .map((node) => node.dataset.id || node.id || node.textContent);
}

const PROJECTS = [
  { id: "p_aaaaaaaaaaaa", name: "Thesis" },
  { id: "p_bbbbbbbbbbbb", name: "Move" },
];

const placeOf = (document, id) => document.querySelector(`[data-id="${id}"] .chat-place`).textContent;

const signedIn = (window, answer = async () => ({ ok: true, json: async () => ({ status: "success" }) })) => {
  window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
  window.App.showPopup = vi.fn();
  window.fetch = vi.fn(answer);
};
const asked = window => window.fetch.mock.calls.map(([path, { method, body }]) => [method, path, ...(body ? [JSON.parse(body)] : [])]);

it("says of a chat how it stands itself, not what its tasks ask", async () => {
  const { window, chatProjects } = await boot([{ id: "lead", project_id: "p_aaaaaaaaaaaa", timestamp: ago(0) }, { id: "part", project_id: "p_aaaaaaaaaaaa", timestamp: ago(0), task: { by: "lead" } }], { projects: PROJECTS });
  const asks = { state: "asking", asks: "Still in use?" };
  for (const own of [undefined, { state: "done" }]) {
    window.App.chatAbout = { ...window.App.chatAbout, standing: row => (row.dataset.id === "lead" ? { ...asks, alone: own } : asks) };
    expect([chatProjects.standing("lead").state, chatProjects.standing("part").state]).toEqual([own?.state || "", "asking"]);
  }
});

it("counts a chat and what it hands out to its project before consens has said so", async () => {
  const [project] = PROJECTS, begun = days => new Date(NOW - days * DAY).toISOString();
  const { window, document, chatProjects } = await boot([
    { id: "part", timestamp: ago(0), task: { by: "lead", begun: begun(0) } },
    // Long there and in no project: somebody took it out.
    { id: "gone", timestamp: ago(1), task: { by: "lead", begun: begun(1) } },
  ], { projects: PROJECTS });
  const row = document.createElement("div");
  row.className = "bookmark";
  Object.assign(row.dataset, { id: "lead", runId: "r1", projectId: project.id });
  row.innerHTML = "<p>lead</p>";
  document.getElementById("bookmarksContainer").prepend(row);
  window.App.runRegistry = { get: id => (id === "r1" ? { runId: "r1", startedAt: NOW, question: "Go", config: { projectId: project.id, planDevice: "d1", coordinates: true } } : null) };
  window.App.connect = { isTemporary: () => false, devices: () => [] };
  window.App.chatList.sync();
  expect(chatProjects.chatsOf(project.id).map(chat => chat.id).sort()).toEqual(["lead", "part"]);
  expect([chatProjects.mainOf(project.id).id, chatProjects.leadOf(project.id).begins]).toEqual(["lead", "r1"]);
});

it("goes from a chat of a project to the first one of the list, and marks the entry Projects for it", async () => {
  const { window, document } = await boot([{ id: "new", timestamp: ago(0) }, { id: "part", project_id: PROJECTS[0].id, timestamp: ago(1) }, { id: "next", timestamp: ago(2) }, { id: "old", timestamp: ago(3) }], { projects: PROJECTS });
  const { chatList } = window.App;
  document.querySelector('.bookmark[data-id="part"]').classList.add("is-active");
  chatList.sync();
  expect(layout(document).filter(name => ["new", "part", "next", "old"].includes(name))).toEqual(["new", "next", "old"]);
  expect([-1, 1].map(step => chatList.neighbour(step)?.dataset.id)).toEqual([undefined, "new"]);
  const marked = () => document.getElementById("sidebarProjects").classList.contains("is-around");
  expect(marked()).toBe(true);
  document.querySelector('.bookmark[data-id="part"]').classList.remove("is-active");
  document.querySelector('.bookmark[data-id="next"]').classList.add("is-active");
  chatList.sync();
  expect(marked()).toBe(false);
});

it("says at the entry Projects what matters most of all of them", async () => {
  const { window, document } = await boot([{ id: "t", timestamp: ago(0), project_id: PROJECTS[0].id }, { id: "m", timestamp: ago(0), project_id: PROJECTS[1].id }, { id: "a", timestamp: ago(0) }], { projects: PROJECTS });
  const stands = {}, entry = document.getElementById("sidebarProjects"), sign = entry.querySelector(".sidebar-tasks-sign");
  window.App.chatAbout = { ...window.App.chatAbout, standing: row => ({ state: stands[row.dataset.id] || "" }) };
  const said = states => {
    Object.assign(stands, { t: "", m: "", a: "" }, states);
    window.App.chatList.sync();
    return [entry.getAttribute("aria-label"), sign.classList.contains("is-waiting"), sign.classList.contains("spinner"), Boolean(sign.querySelector("svg"))];
  };
  expect(said({ t: "running", m: "done" })).toEqual(["Projects, one is working", false, true, false]);
  expect(said({ t: "running", m: "asking" })).toEqual(["Projects, one needs you", true, false, false]);
  expect(said({ m: "done" })).toEqual(["Projects, one has something new", false, false, true]);
  expect(said({ m: "queued" })).toEqual(["Projects", false, false, false]);
  // What a chat beside them does says its own row.
  expect(said({ a: "running" })).toEqual(["Projects", false, false, false]);
});

describe("projects in the sidebar", () => {
  const [thesis, move] = PROJECTS;
  const pins = document => [...document.querySelectorAll("#sidebarPins .sidebar-pin-open")];
  const names = document => pins(document).map(row => row.firstChild.textContent);
  let clock = 0;
  const keeps = async (path, { body }) => ({ ok: true, json: async () => ({ project: { id: path.split("/")[2], name: "Thesis", ...(JSON.parse(body).pinned ? { pinned_at: new Date(NOW + (clock += 1000)).toISOString() } : {}) } }) });

  it("stand in the order they were pinned in, and nothing stands there without one", async () => {
    const { window, document, chatProjects } = await boot([], { projects: PROJECTS });
    const list = document.getElementById("sidebarPins");
    expect([list.hidden, list.childElementCount]).toEqual([true, 0]);
    signedIn(window, keeps);
    await chatProjects.pin(move.id, true);
    await chatProjects.pin(thesis.id, true);
    expect([list.hidden, names(document)]).toEqual([false, ["Move", "Thesis"]]);
    expect(asked(window)).toEqual([move, thesis].map(({ id }) => ["PATCH", `/projects/${id}/pin`, { pinned: true }]));
    await chatProjects.pin(move.id, false);
    await chatProjects.pin(thesis.id, false);
    expect([list.hidden, list.childElementCount]).toEqual([true, 0]);
  });

  it("say themselves how they stand, and the entry says it of the others", async () => {
    const { window, document } = await boot([{ id: "t", timestamp: ago(0), project_id: thesis.id }, { id: "m", timestamp: ago(0), project_id: move.id }],
      { projects: [thesis, { ...move, pinned_at: ago(1) }] });
    const stands = { t: "running", m: "asking" }, entry = document.getElementById("sidebarProjects");
    window.App.chatAbout = { ...window.App.chatAbout, standing: row => ({ state: stands[row.dataset.id] || "" }) };
    const said = () => { window.App.chatList.sync(); return [pins(document)[0].getAttribute("aria-label"), pins(document)[0].querySelector(".sidebar-tasks-sign").dataset.state, entry.getAttribute("aria-label")]; };
    expect(said()).toEqual(["Move, Needs you", "needs", "Projects, one is working"]);
    Object.assign(stands, { t: "", m: "done" });
    expect(said()).toEqual(["Move, Done", "done", "Projects"]);
    stands.m = "queued";
    expect(said()).toEqual(["Move, Waiting", "waits", "Projects"]);
    stands.m = "";
    expect(said()).toEqual(["Move", "", "Projects"]);
    // Read or not: what came of it waits for a click. Work goes first.
    window.bookmarksData.find(({ id }) => id === "m").task = { by: "l", state: "done", left: true };
    expect(said()).toEqual(["Move, Changes waiting", "left", "Projects"]);
    stands.m = "done";
    expect(said()).toEqual(["Move, Changes waiting", "left", "Projects"]);
    stands.m = "running";
    expect(said()).toEqual(["Move, Working", "works", "Projects"]);
  });

  it("have the mark of the open chat or page instead of the entry", async () => {
    const { window, document } = await boot([{ id: "t", timestamp: ago(0), project_id: thesis.id }, { id: "m", timestamp: ago(0), project_id: move.id }],
      { projects: [thesis, { ...move, pinned_at: ago(1) }] });
    const entry = document.getElementById("sidebarProjects"), [row] = pins(document);
    const open = id => {
      document.querySelectorAll(".bookmark").forEach(chat => chat.classList.toggle("is-active", chat.dataset.id === id));
      window.App.chatList.sync();
      return [row.getAttribute("aria-current"), entry.classList.contains("is-around")];
    };
    expect([open("m"), open("t"), open("")]).toEqual([["true", false], [null, true], [null, false]]);
    const page = (names, hash) => {
      document.body.className = names;
      window.location.hash = hash;
      window.dispatchEvent(new window.Event("consensio:view-changed"));
      return [row.getAttribute("aria-current"), entry.getAttribute("aria-current")];
    };
    expect(page("is-watch-view is-project-view", move.id)).toEqual(["page", null]);
    expect(page("is-watch-view is-project-view", thesis.id)).toEqual([null, "page"]);
    expect(page("is-watch-view is-projects-view", "")).toEqual([null, "page"]);
    expect(page("is-watch-view is-usage-view", "")).toEqual([null, null]);
  });

  it("go back where they were when consens does not take it", async () => {
    const { window, document, chatProjects } = await boot([], { projects: [thesis, { ...move, pinned_at: ago(1) }] });
    signedIn(window, async () => ({ ok: false, status: 503, json: async () => ({}) }));
    const way = chatProjects.pin(thesis.id, true);
    expect(names(document)).toEqual(["Move", "Thesis"]);
    await way;
    expect(names(document)).toEqual(["Move"]);
    await chatProjects.pin(move.id, false);
    expect(names(document)).toEqual(["Move"]);
    expect(window.App.showPopup.mock.calls.flat()).toEqual(["This project couldn’t be pinned. Try again.", "This project couldn’t be unpinned. Try again."]);
  });

  it("end as the person wished last, with one request at a time", async () => {
    const { window, document, chatProjects } = await boot([], { projects: PROJECTS });
    let most = 0, open = 0, out, goes;
    const began = new Promise(done => { out = done; }), gate = new Promise(done => { goes = done; });
    signedIn(window, async (path, options) => {
      most = Math.max(most, ++open);
      out();
      await gate;
      open -= 1;
      return keeps(path, options);
    });
    const first = chatProjects.pin(thesis.id, true);
    await began;
    chatProjects.pin(thesis.id, false);
    expect(names(document)).toEqual([]);
    goes();
    await first;
    expect([names(document), asked(window).map(([, , body]) => body.pinned), most]).toEqual([[], [true, false], 1]);
    // Taken back before anything went out.
    await Promise.all([true, false].map(on => chatProjects.pin(thesis.id, on)));
    expect([names(document), asked(window).length]).toEqual([[], 2]);
  });

  it("follow another tab, a new name, and a deletion with its Undo", async () => {
    const { window, document, chatProjects } = await boot([], { projects: PROJECTS });
    signedIn(window);
    chatProjects.renew([thesis, { ...move, pinned_at: ago(1) }]);
    expect(names(document)).toEqual(["Move"]);
    chatProjects.renew([thesis, { ...move, name: "Move to Leipzig", pinned_at: ago(1) }]);
    expect(names(document)).toEqual(["Move to Leipzig"]);
    let undo;
    window.App.undoNotice = { show: ({ onAction }) => { undo = onAction; return {}; } };
    chatProjects.remove(move.id);
    expect([names(document), document.getElementById("sidebarPins").hidden]).toEqual([[], true]);
    undo();
    expect(names(document)).toEqual(["Move to Leipzig"]);
    chatProjects.renew(PROJECTS);
    expect(names(document)).toEqual([]);
    chatProjects.renew([{ ...thesis, pinned_at: ago(1) }]);
    chatProjects.reset();
    window.App.chatList.sync();
    expect(names(document)).toEqual([]);
  });

  it("give the focus to the next row when one is taken out by the keyboard", async () => {
    const { window, document } = await boot([], { projects: PROJECTS.map((project, index) => ({ ...project, pinned_at: ago(2 - index) })) });
    signedIn(window, keeps);
    const unpin = () => {
      const dots = document.querySelector("#sidebarPins .sidebar-pin-options");
      dots.focus();
      dots.click();
      [...document.querySelectorAll('.bookmark-menu [data-action="pin"]')].at(-1).click();
      return document.activeElement;
    };
    expect(unpin().firstChild.textContent).toBe("Move");
    expect(unpin().id).toBe("sidebarProjects");
  });

  it("are renamed in place, outside the button that opens them", async () => {
    const { window, document } = await boot([], { projects: [{ ...thesis, pinned_at: ago(1) }] });
    signedIn(window, async () => ({ ok: true, json: async () => ({ project: { id: thesis.id, name: "Doctorate" } }) }));
    document.querySelector("#sidebarPins .sidebar-pin-options").click();
    document.querySelector('.bookmark-menu [data-action="rename"]').click();
    const field = document.querySelector("#sidebarPins > li > .bookmark-rename-input");
    expect([document.activeElement, field.value]).toEqual([field, "Thesis"]);
    field.value = "Doctorate";
    pressKey(field, "Enter");
    expect([names(document), document.activeElement]).toEqual([["Doctorate"], pins(document)[0]]);
  });
});

describe("the menu of a project", () => {
  it("gives the keyboard back to the button after a choice that opens nothing", async () => {
    const { id } = PROJECTS[0];
    const { window, document } = await boot([{ id: "a", timestamp: NOW, project_id: id }], { projects: PROJECTS });
    signedIn(window);
    const button = document.getElementById("projectPageMenu"), stop = vi.fn();
    button.focus();
    window.App.projectMenu.open(button, id, { keyboard: true, stop });
    document.querySelector('.bookmark-menu [data-action="stop"]').click();
    expect(document.activeElement).toBe(button);
    expect(stop).toHaveBeenCalledOnce();
  });

  const menuOf = (document, window, id, options) => {
    const button = document.getElementById("projectPageMenu");
    window.App.projectMenu.open(button, id, options);
    return [...document.querySelectorAll(".bookmark-menu-item")];
  };

  it("pins, renames and deletes a project on its tile", async () => {
    const { id } = PROJECTS[0];
    const { window, document } = await boot([{ id: "pinned", project_id: id, pinned: true, timestamp: NOW }], { projects: PROJECTS });
    expect(window.App.chatProjects.homeOf("pinned")).toBe(id);
    for (const project of PROJECTS) {
      const actions = menuOf(document, window, project.id, { overview: true });
      expect(actions.map(item => item.dataset.action)).toEqual(["pin", "rename", "delete"]);
      window.App.chatProjects.menus.close();
    }
  });

  it("holds everything that can be done with one, and what it cannot is not there", async () => {
    const { window, document } = await boot([], { projects: PROJECTS });
    const stop = vi.fn();
    const all = menuOf(document, window, "p_aaaaaaaaaaaa", { chat: true, stop, place: "Mac · Projekte" });
    expect(all.map(item => item.dataset.action)).toEqual(["pin", "new", "rename", "instructions", "stop", "delete"]);
    expect([document.querySelector(".bookmark-menu").getAttribute("aria-label"), document.querySelector(".bookmark-menu-note").textContent]).toEqual(["Project options: Thesis", "Mac · Projekte"]);
    all[4].click();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(menuOf(document, window, "p_aaaaaaaaaaaa").map(item => item.dataset.action)).toEqual(["pin", "rename", "instructions", "delete"]);
    // The same button closes it.
    expect(menuOf(document, window, "p_aaaaaaaaaaaa")).toEqual([]);
  });

  it("keeps a rename through word selection and cancels on the next Escape", async () => {
    const { window, document } = await boot([], { projects: [PROJECTS[0]] });
    menuOf(document, window, PROJECTS[0].id).find(item => item.dataset.action === "rename").click();
    const field = document.querySelector(".bookmark-rename-input");
    expect(document.activeElement).toBe(field);
    field.value = "仕事";
    expectWordSelection(field);
    expect(pressKey(field, "Escape")).toBe(true);
    expect(field.isConnected).toBe(false);
    expect(window.App.chatProjects.nameOf(PROJECTS[0].id)).toBe("Thesis");
  });

  it("gives it another name at once, and the one before when the server refuses", async () => {
    const { window, document, chatProjects } = await boot([], { projects: [{ ...PROJECTS[0], auto: true }] });
    let answer;
    signedIn(window, () => new Promise(resolve => { answer = resolve; }));
    menuOf(document, window, PROJECTS[0].id).find(item => item.dataset.action === "rename").click();
    const field = document.querySelector(".bookmark-rename-input");
    field.value = "  My   thesis ";
    pressKey(field, "Enter");
    expect(chatProjects.nameOf(PROJECTS[0].id)).toBe("My thesis");
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    expect(asked(window)).toEqual([["PATCH", "/projects/p_aaaaaaaaaaaa", { name: "My thesis" }]]);
    answer({ ok: false, status: 500, json: async () => ({}) });
    await vi.waitFor(() => expect(chatProjects.nameOf(PROJECTS[0].id)).toBe("Thesis"));
    expect(window.App.showPopup).toHaveBeenCalledTimes(1);
  });
});

describe("a project that begins with a message", () => {
  const title = "Write a birthday song for Lena with three verses";

  it("is there with its first message, is made at the server once, and is called what its chat is called", async () => {
    const { window, chatProjects } = await boot([], { projects: [] });
    signedIn(window, async (path, { method, body }) => ({ ok: true, json: async () => ({ project: { id: path.split("/")[2] || JSON.parse(body).id, name: JSON.parse(body || "{}").name || "x", auto: method === "POST" || JSON.parse(body).auto === true } }) }));
    chatProjects.startNew();
    expect([chatProjects.all(), chatProjects.fixes()]).toEqual([[], false]);
    const id = chatProjects.begin(title);
    expect([chatProjects.armed(), chatProjects.about(id).name.length > 0, title.startsWith(chatProjects.about(id).name.replace(/…$/, ""))]).toEqual([id, true, true]);
    // Nothing went out so far: the message has not either.
    expect(window.fetch).not.toHaveBeenCalled();
    expect(await Promise.all([chatProjects.made(id), chatProjects.made(id)])).toEqual([id, id]);
    expect(asked(window)).toHaveLength(1);
    expect(asked(window)[0].slice(0, 2)).toEqual(["POST", "/projects"]);
    expect(asked(window)[0][2]).toMatchObject({ id, auto: true });
  });

  it("is not called after a task that ended before its first chat", async () => {
    const [{ id }] = PROJECTS, chat = (name, days, more) => ({ id: name, project_id: id, title: `Called ${name}`, title_source: "generated", timestamp: ago(days), ...more });
    const { window } = await boot([chat("lead", 0), chat("part", 1, { task: { by: "lead" } })], { projects: [] });
    signedIn(window, async () => ({ ok: true, json: async () => ({ project: { id, name: "Called lead" } }) }));
    await window.App.chatProjects.adopt([{ ...PROJECTS[0], auto: true }]);
    window.App.chatList.sync();
    await vi.waitFor(() => expect(asked(window)).toContainEqual(["PATCH", `/projects/${id}`, { name: "Called lead", auto: true }]));
  });

  it("takes the title while the first answer is still written, and is called New project until then", async () => {
    const chat = "0123456789abcdef0123456789abcdef", own = `pc_mac_${chat}`, words = "ich möchte dass du innovationsforschung für…";
    const { window, chatProjects } = await boot([], { projects: [] });
    window.App.connect = { chat: id => (id === own ? { device: "mac", chat } : null), devices: () => [] };
    const refused = [true];
    signedIn(window, async (path, { method, body }) => (method === "PATCH" && refused.shift()
      ? { ok: false, status: 503, json: async () => ({}) }
      : { ok: true, json: async () => ({ project: { id: PROJECTS[0].id, name: JSON.parse(body || "{}").name || words } }) }));
    await chatProjects.adopt([{ id: PROJECTS[0].id, name: words, auto: true, created_at: new Date(NOW - 5000).toISOString() }]);
    expect([chatProjects.nameOf(PROJECTS[0].id), chatProjects.about(PROJECTS[0].id).name]).toEqual(["New project", "New project"]);
    // Its chat is no entry of the list yet. The first words come back as a title, too, and are none.
    await chatProjects.join(own, PROJECTS[0].id);
    chatProjects.titled(own, "ich möchte dass du innovationsforschung für uns machst", "user");
    expect(asked(window).filter(([method]) => method === "PATCH")).toEqual([]);
    const later = window.setTimeout;
    window.setTimeout = (fn, ms) => later(fn, ms === 5000 ? 0 : ms);
    chatProjects.titled(own, "Innovationsforschung für consens", "generated");
    await vi.waitFor(() => expect(chatProjects.nameOf(PROJECTS[0].id)).toBe("Innovationsforschung für consens"));
    expect(asked(window).filter(([method]) => method === "PATCH")).toHaveLength(2);
  });

  it("is called by the topic that comes with the title of its first chat", async () => {
    const [{ id }] = PROJECTS;
    const { window, chatProjects } = await boot([{ id: "lead", project_id: id, title: "Heat pump for a 1978 house", title_source: "generated", topic: "Heat pump", timestamp: ago(0) }], { projects: [] });
    signedIn(window, async (path, { body }) => ({ ok: true, json: async () => ({ project: { id, name: JSON.parse(body).name } }) }));
    await chatProjects.adopt([{ ...PROJECTS[0], auto: true }]);
    window.App.chatList.sync();
    await vi.waitFor(() => expect(asked(window)).toContainEqual(["PATCH", `/projects/${id}`, { name: "Heat pump", auto: true }]));
    await vi.waitFor(() => expect(chatProjects.nameOf(id)).toBe("Heat pump"));
  });

  it("tells a new chat its name and its newest chats, and nothing where there is only its own beginning", async () => {
    const [{ id, name }] = PROJECTS, chat = "0123456789abcdef0123456789abcdef";
    const chats = Array.from({ length: 6 }, (_, at) => ({ id: at ? `c${at}` : `pc_mac_${chat}`, project_id: id, title: `Chat ${at}`, timestamp: ago(at) }));
    const { window, chatProjects } = await boot(chats, { projects: [PROJECTS[0], { ...PROJECTS[1], auto: true }] });
    window.App.connect = { chat: own => (own === `pc_mac_${chat}` ? { device: "mac", chat } : null), devices: () => [] };
    window.App.connectTasks = { ...window.App.connectTasks, gist: own => (own === `pc_mac_${chat}` ? "Some good ideas." : "") };
    const page = chatProjects.glance(id);
    expect(page.name).toBe(name);
    expect(page.chats).toHaveLength(5);
    expect(page.chats.slice(0, 2)).toEqual([{ title: "Chat 0", chat_id: chat, gist: "Some good ideas." }, { title: "Chat 1" }]);
    expect([chatProjects.glance(PROJECTS[1].id), chatProjects.glance(null)]).toEqual([null, null]);
  });

  it("goes back to the first words when no title comes", async () => {
    const { chatProjects } = await boot([], { projects: [{ id: PROJECTS[0].id, name: "Write a song…", auto: true, created_at: new Date(NOW - 46_000).toISOString() }] });
    expect(chatProjects.nameOf(PROJECTS[0].id)).toBe("Write a song…");
  });

  it("is gone without a trace when its message is not sent", async () => {
    const { window, document, chatProjects } = await boot([], { projects: [] });
    signedIn(window);
    chatProjects.startNew();
    const id = chatProjects.begin(title);
    document.getElementById("newRunButton").click();
    expect([chatProjects.about(id), chatProjects.all(), chatProjects.armed()]).toEqual([null, [], null]);
    expect(window.fetch).not.toHaveBeenCalled();
  });

  it("stays as long as its message waits for the connection, also over a reload, and is over when that is taken back", async () => {
    const { window, chatProjects } = await boot([], { projects: [] });
    signedIn(window);
    const waiting = new Set();
    window.App.connectOutbox = { begins: id => waiting.has(id), apart: vi.fn() };
    const id = chatProjects.begin(title), sketch = chatProjects.sketch(id);
    expect([chatProjects.all(), sketch.name]).toEqual([[], chatProjects.nameOf(id)]);
    waiting.add(id);
    chatProjects.awaited([sketch]);
    chatProjects.disarm();
    expect(chatProjects.all().map(project => project.id)).toEqual([id]);
    const reloaded = await boot([], { projects: [] }), again = reloaded.chatProjects;
    reloaded.window.App.connectOutbox = window.App.connectOutbox;
    again.awaited([sketch]);
    expect([again.about(id).name, again.unsaved(id)]).toEqual([sketch.name, true]);
    // The list of the account does not know it yet, and once it does, it is an ordinary one.
    again.renew([]);
    expect(again.known(id)).toBe(true);
    again.renew([{ id, name: "Birthday song" }]);
    expect([again.about(id).name, again.unsaved(id), again.sketch(id)]).toEqual(["Birthday song", false, null]);
    waiting.clear();
    chatProjects.awaited([]);
    expect(chatProjects.known(id)).toBe(false);
  });

  it("takes its message along nowhere once it is deleted without consens having heard of it", async () => {
    const { window, chatProjects } = await boot([], { projects: [] });
    signedIn(window, async () => { throw new TypeError("Failed to fetch"); });
    window.App.connectOutbox = { begins: () => true, apart: vi.fn() };
    const id = chatProjects.begin(title);
    expect(await chatProjects.made(id)).toBe(id);
    chatProjects.disarm();
    chatProjects.remove(id);
    await chatProjects.settle();
    expect([chatProjects.known(id), await chatProjects.made(id), window.App.connectOutbox.apart.mock.calls]).toEqual([false, null, [[id]]]);
    expect(window.App.showPopup).not.toHaveBeenCalled();
  });

  it("lets the message go out as a chat of its own where the project cannot be made", async () => {
    const { window, chatProjects } = await boot([], { projects: [] });
    signedIn(window, async () => ({ ok: false, status: 409, json: async () => ({ error: "You can keep up to 100 projects." }) }));
    chatProjects.startNew();
    const id = chatProjects.begin(title);
    expect(await chatProjects.made(id)).toBeNull();
    expect(chatProjects.about(id)).toBeNull();
    expect(window.App.showPopup).toHaveBeenCalledTimes(1);
    expect(await chatProjects.made("p_gone00000000")).toBeNull();
  });
});

describe("projects in the chat list", () => {
  const CHATS = [
    { id: "a", timestamp: ago(0) },
    { id: "t1", timestamp: ago(3), project_id: "p_aaaaaaaaaaaa" },
    { id: "t2", timestamp: ago(1), project_id: "p_aaaaaaaaaaaa" },
    { id: "m1", timestamp: ago(0), project_id: "p_bbbbbbbbbbbb", pinned: true, pinned_at: ago(0) },
    { id: "p", timestamp: ago(40), pinned: true, pinned_at: ago(1) },
  ];

  it("has no row for a project nor for its chats, and a pinned chat keeps its own", async () => {
    const { document } = await boot(CHATS, { projects: PROJECTS });
    expect(layout(document)).toEqual(["Pinned", "m1", "p", "Today", "a", "bookmarksLoadMore"]);
    expect(["a", "t1", "m1"].map(id => placeOf(document, id))).toEqual(["", "Thesis", "Move"]);
    expect(document.querySelector('[data-id="t1"]').classList.contains("in-project")).toBe(true);
    const list = document.getElementById("bookmarksContainer");
    expect([list.className, document.getElementById("sidebarProjects").hidden]).toEqual(["is-plain", false]);
  });

  it("has no project on any chat, for an account without any", async () => {
    const { window, document } = await boot([{ id: "a", timestamp: ago(0), project_id: "p_gone00000000" }]);
    expect(layout(document)).toEqual(["Today", "a", "bookmarksLoadMore"]);
    expect(document.querySelector('[data-id="a"]').classList.contains("in-project")).toBe(false);
    expect(placeOf(document, "a")).toBe("");
    expect(document.getElementById("bookmarksContainer").className).toBe("is-plain");
    // The way to the first one is there for whoever is signed in, and for nobody else.
    expect(document.getElementById("sidebarProjects").hidden).toBe(false);
    window.App.chatProjects.reset();
    window.App.chatList.sync();
    expect(document.getElementById("sidebarProjects").hidden).toBe(true);
  });

  it("offers the projects a chat can move to, and nothing where there is none", async () => {
    const { window, document, chatProjects } = await boot(CHATS, { projects: PROJECTS });
    signedIn(window);
    const button = document.querySelector(".bookmark-menu-button");
    chatProjects.pickFor(button, ["a"]);
    const items = [...document.querySelectorAll('.bookmark-menu [role="menuitemradio"]')];
    expect(items.map(item => item.textContent)).toEqual(["Move", "Thesis"]);
    expect(document.querySelector(".bookmark-menu input, .bookmark-menu [data-action='new']")).toBeNull();
    items[1].click();
    expect(placeOf(document, "a")).toBe("Thesis");
    const none = await boot([{ id: "a", timestamp: ago(0) }]);
    expect(none.chatProjects.choices()).toEqual([]);
  });

  it("begins a new chat in a project, and an ordinary one from the sidebar", async () => {
    const { document, chatProjects } = await boot(CHATS, { projects: PROJECTS });
    chatProjects.newChat("p_aaaaaaaaaaaa");
    expect([chatProjects.armed(), chatProjects.fixes()]).toEqual(["p_aaaaaaaaaaaa", true]);
    document.getElementById("newRunButton").click();
    expect([chatProjects.armed(), chatProjects.fixes()]).toEqual([null, false]);
  });

  it("moves a chat at once and puts it back when the server refuses", async () => {
    const data = [{ id: "a", timestamp: ago(0) }];
    const { window, document, chatProjects } = await boot(data, { projects: [PROJECTS[0]] });
    const user = { uid: "u1", getIdToken: async () => "token" };
    window.auth = { currentUser: user };
    window.App.showPopup = vi.fn();
    let answer;
    window.fetch = vi.fn(() => new Promise((resolve) => { answer = resolve; }));

    const moving = chatProjects.move("a", "p_aaaaaaaaaaaa");
    expect(placeOf(document, "a")).toBe("Thesis");
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    answer({ ok: false, status: 500, json: async () => ({ detail: "The chat could not be moved." }) });
    await moving;

    expect(placeOf(document, "a")).toBe("");
    expect(data[0].project_id).toBeNull();
    expect(window.App.showPopup).toHaveBeenCalledWith("This chat couldn’t be moved. Try again.");
    const [path, request] = window.fetch.mock.calls[0];
    expect(path).toBe("/bookmarks/a/project");
    expect(JSON.parse(request.body)).toEqual({ project_id: "p_aaaaaaaaaaaa" });
  });

  it("forgets a project the server no longer has, whatever language its sentence is in", async () => {
    const data = [{ id: "a", timestamp: ago(0) }];
    const { window, document, chatProjects } = await boot(data, { projects: [PROJECTS[0]] });
    window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    window.App.showPopup = vi.fn();
    // main.py's error shape (error_body), the sentence as a German reader gets it.
    window.fetch = vi.fn(async () => ({ ok: false, status: 404,
      json: async () => ({ error: "Projekt nicht gefunden", code: "project_not_found" }) }));

    expect(await chatProjects.move("a", "p_aaaaaaaaaaaa")).toBe(false);

    expect(window.App.showPopup).toHaveBeenCalledWith("That project no longer exists.");
    expect(chatProjects.known("p_aaaaaaaaaaaa")).toBe(false);
  });

  it("sends a deletion still offering its Undo when asked to settle (logout)", async () => {
    const data = [{ id: "t1", timestamp: ago(1), project_id: "p_aaaaaaaaaaaa" }];
    const { window, document, chatProjects } = await boot(data, { projects: [PROJECTS[0]] });
    window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    window.App.undoNotice = { show: options => ({ settle: () => options.onExpire(), focusAction() {} }) };
    window.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ status: "success" }) }));

    chatProjects.remove("p_aaaaaaaaaaaa");
    expect(chatProjects.all()).toEqual([]);
    expect(window.fetch).not.toHaveBeenCalled();

    await chatProjects.settle();
    const [path, request] = window.fetch.mock.calls[0];
    expect(path).toBe("/projects/p_aaaaaaaaaaaa");
    expect(request.method).toBe("DELETE");
    expect(data[0].project_id).toBeNull();
  });
});
