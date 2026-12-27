/**
 * App.connectTools: the skills and tools of Claude Code and Codex a computer
 * lists, what the page may do about them, and how an answer names them.
 */
import { afterEach, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const DEVICE = "a1b2c3d4e5f60718";
const FOLDER = { id: "a00000000001", name: "website", place: "Projekte" };
const LETTERS = { id: "111111111111", kind: "skill", name: "letters", source: "claude", folder: "", on: true };
const CHARTS = { id: "222222222222", kind: "skill", name: "charts", source: "codex", folder: FOLDER.id, on: true, only: "chatgpt" };
const DOCS = { id: "333333333333", kind: "server", name: "docs", source: "codex", folder: "", on: false };
const plan = { state: "ready", models: [{ id: "m1", label: "M1", efforts: [], default: true }], usage: [] };

const contexts = [];
afterEach(() => { contexts.splice(0).forEach(ctx => ctx.window.close()); vi.restoreAllMocks(); });

async function boot({ tools = [LETTERS, CHARTS, DOCS], most = "all", answer, model = "plan:claude:m1", login = false, settings = true } = {}) {
  const calls = [];
  const shown = { most, asking: "", now: Date.now(), folders: [FOLDER], devices: [], key: { id: "", state: "allowed", code: "" }, ...(tools && { tools }) };
  const ctx = loadScripts(["static/js/connect.js", "static/js/connect-access.js", "static/js/connect-tools.js", ...(login ? ["static/js/connect-login.js"] : []), ...(settings ? ["static/js/connect-approve.js"] : [])], { before(w) {
    w.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    w.App = { withRequestDeadline: run => run(new AbortController().signal), t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
      connectKey: { of: async () => null, sent: async ({ body }, send) => send(JSON.stringify(body)) }, connectScene: { icon: () => "" }, toast: vi.fn(), showPopup: vi.fn(),
      agentChat: { pick: () => ({ model_id: model, device_id: DEVICE }), openChat: () => "", nextChat: () => "" }, readJson: response => response.json(),
      httpError: (response, data) => Object.assign(new Error("no"), { status: response.status, code: data?.code, data }) };
    w.fetch = vi.fn(async (url, options = {}) => {
      const path = String(url).replace(`/connect/d/${DEVICE}`, ""), method = options.method || "GET";
      if (path === "/agent/connect") {
        return new Response(JSON.stringify({ enabled: true, providers: ["claude", "chatgpt"],
          devices: [{ id: DEVICE, name: "Mac", platform: "macos", online: true, access: 1, providers: { claude: plan, chatgpt: plan } }] }));
      }
      if (method !== "GET") calls.push([method, path, options.body && JSON.parse(options.body)]);
      const given = answer?.(method, path, shown);
      return new Response(JSON.stringify(given ? given[1] : path.startsWith("/access") ? shown : {}), { status: given ? given[0] : 200 });
    });
  } });
  contexts.push(ctx);
  const { App, document } = ctx.window;
  App.connect.setAccess("u1", { claude: true, chatgpt: true });
  await vi.waitFor(() => expect(App.connect.status()).toBe("ready"));
  await App.connectAccess.refresh(DEVICE);
  const node = (tag, className, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
  const rows = () => App.connectApprove.rows(App.connect.devices()[0], { node, data: node, rerender: vi.fn(),
    openRow: (_, name, label, value, draw) => ({ name, label, value, lines: draw() }),
    action: (_, key, label, run) => { const press = node("button", key, label); press.addEventListener("click", run); return press; } });
  const row = () => rows().find(item => item.name === "tools");
  const line = name => row().lines.find(item => item.querySelector(".connect-access-name")?.textContent === name);
  const note = name => line(name).querySelector("small").textContent;
  return { App, document, calls, shown, row, line, note, press: name => line(name).querySelector("button").click() };
}

it("lists what the computer has, by name, with where it is from", async () => {
  const { row, note, line } = await boot();
  expect([row().label, row().value]).toEqual(["Skills and tools", "2 on"]);
  expect(row().lines.slice(1).map(item => item.querySelector(".connect-access-name").textContent)).toEqual(["charts", "docs", "letters"]);
  expect([note("charts"), note("docs"), note("letters")]).toEqual(["Skill · Codex · website · Only with ChatGPT", "Tools · Codex", "Skill · Claude Code"]);
  expect(line("docs").querySelector("button").getAttribute("aria-label")).toBe("Turn on: docs");
});

it.each([["a program that knows none", { tools: null }], ["a computer with nothing set up", { tools: [] }], ["less than the whole computer", { most: "folder" }]])("shows no row for %s", async (_, options) => {
  const { App, row } = await boot(options);
  expect(row()).toBe(undefined);
  expect(App.connectTools.skills()).toEqual([]);
});

it("switches off by itself and on only by asking at the computer", async () => {
  const { calls, shown, note, press, line } = await boot({ answer(method, path, now) {
    if (method === "DELETE") { now.tools = now.tools.map(item => (path.endsWith(item.id) ? { ...item, on: false } : item)); return [200, {}]; }
    if (method === "POST") { now.asking = "tool"; return [202, { asking: "tool", command: "consens-connect asks" }]; }
    return null;
  } });
  press("letters");
  await vi.waitFor(() => expect(line("letters").querySelector("button").textContent).toBe("Turn on"));
  press("docs");
  await vi.waitFor(() => expect(note("docs")).toBe("Type this on Mac: ~/.consens/bin/consens-connect asks"));
  expect(line("docs").querySelector("button").textContent).toBe("Turn on");
  expect(calls).toEqual([["DELETE", `/access/tools/${LETTERS.id}`, undefined], ["POST", "/access/ask", { what: "tool", tool: DOCS.id }]]);
  // Confirmed there: the page looks again by itself.
  Object.assign(shown, { asking: "", tools: [{ ...DOCS, on: true }] });
  await vi.waitFor(() => expect(line("docs").querySelector("button").textContent).toBe("Turn off"), { timeout: 4000 });
  expect(note("docs")).toBe("Tools · Codex");
});

it.each([["busy", "Another question is still open on Mac."], ["declined", "This was declined on Mac. You can ask again in an hour."], ["tool_unknown", "That didn’t work. Try again."],
  ["device_offline", "Mac didn’t answer. Try again."]])("says why it could not ask: %s", async (code, words) => {
  const { note, press } = await boot({ answer: method => (method === "POST" ? [409, { code }] : null) });
  press("docs");
  await vi.waitFor(() => expect(note("docs")).toBe(words));
  expect(note("letters")).toBe("Skill · Claude Code");
});

it("a failed switch-off leaves it on and says so", async () => {
  const { App, press, line } = await boot({ answer: method => (method === "DELETE" ? [503, { code: "device_offline" }] : null) });
  press("letters");
  await vi.waitFor(() => expect(App.toast).toHaveBeenCalledWith({ message: "It couldn’t be turned off. Try again.", tone: "error" }));
  expect(line("letters").querySelector("button").textContent).toBe("Turn off");
});

it("offers the skills of the next message: on, for its plan, its folder and the whole computer", async () => {
  const here = async (options, access) => {
    const { App } = await boot({ ...options, settings: false });
    expect(App.connectApprove).toBeUndefined();
    if (access) await App.connectAccess.choose(access, access === "folder" ? FOLDER : null);
    return App.connectTools.skills();
  };
  expect(await here({})).toEqual(["letters"]);
  expect(await here({ tools: [{ ...LETTERS, on: false }, DOCS] })).toEqual([]);
  expect(await here({ tools: [{ ...CHARTS, folder: "" }] })).toEqual([]);
  expect(await here({ tools: [{ ...CHARTS, folder: "" }], model: "plan:chatgpt:m1" })).toEqual(["charts"]);
  expect(await here({}, "folder")).toEqual([]);
});

const signed = (method, path) => method === "POST" && path.endsWith("/login");
const wanting = (logins, more = {}) => ({ ...DOCS, on: true, logins, ...more });

it("says which tool wants a login, opens the page at the computer and looks until it is over", async () => {
  const { App, calls, shown, note, line } = await boot({ tools: [wanting({ claude: "needed", chatgpt: "in" }), LETTERS], login: true, answer(method, path, now) {
    if (!signed(method, path)) return null;
    now.tools = [wanting({ claude: "open", chatgpt: "in" })];
    return [202, { state: "opening" }];
  } });
  const enter = () => [...line("docs").querySelectorAll("button")].find(one => /^login-/.test(one.className));
  expect([note("docs"), enter().textContent, enter().getAttribute("aria-label")]).toEqual(["Needs a sign-in for Claude", "Sign in", "Sign in: docs"]);
  expect(line("letters").querySelectorAll("button")).toHaveLength(1);
  enter().click();
  await vi.waitFor(() => expect(note("docs")).toBe("Continue in the browser on Mac."));
  expect(enter().textContent).toBe("Open again");
  expect(calls).toEqual([["POST", `/access/tools/${DOCS.id}/login`, { provider: "claude" }]]);
  expect(App.showPopup).not.toHaveBeenCalled();
  shown.tools = [wanting({ claude: "failed", chatgpt: "in" })];
  await vi.waitFor(() => expect(note("docs")).toBe("The sign-in didn’t work."), { timeout: 4000 });
  shown.tools = [wanting({ claude: "in", chatgpt: "in" })];
  await App.connectAccess.refresh(DEVICE, { force: true });
  expect([note("docs"), enter()]).toEqual(["Tools · Codex · Signed in", undefined]);
  shown.tools = [wanting({ chatgpt: "needed" }, { only: "chatgpt" })];
  await App.connectAccess.refresh(DEVICE, { force: true });
  expect(note("docs")).toBe("Needs a sign-in");
});

it("a computer that cannot open it says so, and one that knows no logins offers none", async () => {
  const { App, line } = await boot({ tools: [wanting({ claude: "needed" })], login: true, answer: (method, path) => (signed(method, path) ? [409, { code: "login_unavailable" }] : null) });
  line("docs").querySelector("button").click();
  await vi.waitFor(() => expect(App.showPopup).toHaveBeenCalledWith("That didn’t work. Try again."));
  const { note, line: other } = await boot({ tools: [{ ...DOCS, on: true }], login: true });
  expect([note("docs"), other("docs").querySelectorAll("button").length]).toEqual(["Tools · Codex", 1]);
});

it("under the last answer that went without a tool stands the way to log in, and then that it can be used", async () => {
  const { App, document, shown } = await boot({ tools: [wanting({ claude: "needed" })], login: true, answer(method, path, now) {
    if (!signed(method, path)) return null;
    now.tools = [wanting({ claude: "open" })];
    return [202, { state: "opening" }];
  } });
  const chat = App.connect.chatId(DEVICE, "c".repeat(32));
  const turn = { id: "t1", status: "completed", plan_chat: chat, agent_settings: { model_id: "plan:claude:m1" }, agent_activity: [{ kind: "tool", name: "own_tool", server: "docs", tool: "", status: "failed", login: DOCS.id }] };
  document.body.innerHTML = "<div><p id=one></p></div><div><p id=two></p></div>";
  const [one, two] = ["one", "two"].map(id => document.getElementById(id));
  const said = () => [...document.querySelectorAll(".tool-logins:not([hidden]) .tool-login")].map(row => row.textContent);
  App.connectLogin.under(one, turn);
  await vi.waitFor(() => expect(said()).toEqual(["docs needs a sign-in.Sign in"]));
  App.connectLogin.under(two, { ...turn, id: "t2" });
  expect(said()).toHaveLength(1);
  expect(one.nextElementSibling.hidden).toBe(true);
  two.nextElementSibling.querySelector("button").click();
  await vi.waitFor(() => expect(said()).toEqual(["Continue in the browser on Mac.Open again"]));
  shown.tools = [wanting({ claude: "in" })];
  await vi.waitFor(() => expect(said()).toEqual(["You’re signed in to docs. Your next message can use it."]), { timeout: 4000 });
  // While the next answer is written, and in a chat that never waited for it, nothing of it stands there.
  App.connectLogin.under(two, null);
  expect(two.nextElementSibling).toBe(null);
  expect(said()).toEqual([]);
  shown.tools = [];
  await App.connectAccess.refresh(DEVICE, { force: true });
  expect(said()).toEqual([]);
});

it("reads nothing but what it knows", async () => {
  const { App } = await boot();
  const [one, ...rest] = App.connectTools.read([{ id: DOCS.id, name: "<b>x</b>", kind: "odd", source: "odd", on: "yes", only: "odd", command: "secret" }, { id: "../x", name: "y" }, null, { id: LETTERS.id }]);
  expect([one, rest]).toEqual([{ id: DOCS.id, name: "<b>x</b>", kind: "server", source: "claude", folder: "", on: false, only: "", logins: {} }, []]);
});

it("an answer says which tool ran, and which server did not start", () => {
  const ctx = loadScripts(["static/js/agent-activity.js"], { body: '<div id="host"></div>', before(w) {
    w.App = { t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]) };
  } });
  contexts.push(ctx);
  const host = ctx.document.getElementById("host");
  const { App } = ctx.window;
  const step = (more, number) => ({ version: 1, kind: "tool", id: `c${number}/tool`, name: "own_tool", server: "docs", ...more });
  App.agentActivity.render(host, { running: false, elapsedMs: 9000, status: "succeeded", events: [
    step({ tool: "", status: "failed" }, 1), step({ server: "tickets", tool: "", status: "failed", login: DOCS.id }, 4), step({ server: "web", tool: "search", status: "succeeded" }, 2), step({ server: "web", tool: "open", status: "failed" }, 3)] });
  const words = host.textContent;
  for (const said of ["docs didn’t start", "tickets needs a sign-in", "Used web · search", "Couldn’t use web · open"]) expect(words).toContain(said);
  expect(App.agentActivity.stepWords(step({ tool: "search" }, 4))).toBe("Using docs · search…");
});
