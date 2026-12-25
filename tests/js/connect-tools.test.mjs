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

async function boot({ tools = [LETTERS, CHARTS, DOCS], most = "all", answer, model = "plan:claude:m1" } = {}) {
  const calls = [];
  const shown = { most, asking: "", now: Date.now(), folders: [FOLDER], devices: [], key: { id: "", state: "allowed", code: "" }, ...(tools && { tools }) };
  const ctx = loadScripts(["static/js/connect.js", "static/js/connect-access.js", "static/js/connect-tools.js", "static/js/connect-approve.js"], { before(w) {
    w.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
    w.App = { withRequestDeadline: run => run(new AbortController().signal), t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
      connectKey: { of: async () => null }, connectScene: { icon: () => "" }, toast: vi.fn(),
      agentChat: { pick: () => ({ model_id: model, device_id: DEVICE }), nextChat: () => "" }, readJson: response => response.json(),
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
  return { App, calls, shown, row, line, note, press: name => line(name).querySelector("button").click() };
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
    const { App } = await boot(options);
    if (access) await App.connectAccess.choose(access, access === "folder" ? FOLDER : null);
    return App.connectTools.skills();
  };
  expect(await here({})).toEqual(["letters"]);
  expect(await here({ tools: [{ ...LETTERS, on: false }, DOCS] })).toEqual([]);
  expect(await here({ tools: [{ ...CHARTS, folder: "" }] })).toEqual([]);
  expect(await here({ tools: [{ ...CHARTS, folder: "" }], model: "plan:chatgpt:m1" })).toEqual(["charts"]);
  expect(await here({}, "folder")).toEqual([]);
});

it("reads nothing but what it knows", async () => {
  const { App } = await boot();
  const [one, ...rest] = App.connectTools.read([{ id: DOCS.id, name: "<b>x</b>", kind: "odd", source: "odd", on: "yes", only: "odd", command: "secret" }, { id: "../x", name: "y" }, null, { id: LETTERS.id }]);
  expect([one, rest]).toEqual([{ id: DOCS.id, name: "<b>x</b>", kind: "server", source: "claude", folder: "", on: false, only: "" }, []]);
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
    step({ tool: "", status: "failed" }, 1), step({ server: "web", tool: "search", status: "succeeded" }, 2), step({ server: "web", tool: "open", status: "failed" }, 3)] });
  const words = host.textContent;
  for (const said of ["docs didn’t start", "Used web · search", "Couldn’t use web · open"]) expect(words).toContain(said);
  expect(App.agentActivity.stepWords(step({ tool: "search" }, 4))).toBe("Using docs · search…");
});
