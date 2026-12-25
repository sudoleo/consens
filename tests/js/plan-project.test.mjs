/**
 * A project's instructions on the way to a chat on the user's computer
 * (plan-project.js, connect.js): they go with every message, are shown once
 * before they reach an AI that works in the person's files, and nothing asks
 * once a message is on its way.
 */
import { webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const DEVICE = "a1b2c3d4e5f60718", CHAT = "c".repeat(32), OWN = `pc_${DEVICE}_${CHAT}`;
const CAR = "p_aaaaaaaaaaaa", TAX = "p_bbbbbbbbbbbb";
const ready = { state: "ready", models: [{ id: "m1", label: "M1", efforts: [], default: true }], usage: [] };
const mark = async text => (text ? Buffer.from(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex").slice(0, 12) : "");
const contexts = [];
afterEach(() => { contexts.splice(0).forEach(ctx => ctx.window.close()); });

async function boot({ tasks = null, allowed = true, guides = 1, text = "Prices in euros.", placed = { [CHAT]: CAR }, projects = true, answer = true } = {}) {
  const state = { brought: [], sent: [], text, status: 200, asked: [], toasts: [], answer };
  const ctx = loadScripts(["static/js/connect.js", "static/js/connect-key.js", "static/js/modal-dialog.js", "static/js/chat-list.js", "static/js/chat-projects.js",
    "static/js/project-instructions.js", "static/js/plan-project.js"], {
    body: `<div id="bookmarksContainer"></div>`,
    before(w) {
      w.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
      Object.defineProperty(w, "crypto", { value: webcrypto });
      Object.assign(w, { TextEncoder, Uint8Array, bookmarksData: [] });
      w.matchMedia = () => ({ matches: false, addEventListener() {} });
      w.App = { withRequestDeadline: run => run(new AbortController().signal), t: (words, vars = {}) => words.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
        readJson: response => response.json(), errorFields: data => data, authState: { generation: 1 }, showPopup: vi.fn(),
        httpError: (response, data) => Object.assign(new Error("no"), { status: response.status, code: data?.code }),
        toast: vi.fn(options => { state.toasts.push(options.message); }),
        confirm: vi.fn(async options => { state.asked.push(options); return state.answer; }) };
      w.fetch = vi.fn(async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : null;
        if (url === "/agent/connect") return new Response(JSON.stringify({ enabled: true, providers: ["claude"],
          devices: [{ id: DEVICE, name: "Mac", online: true, access: 2, ...(tasks ? { schedules: 2 } : {}), ...(guides ? { guides } : {}), providers: { claude: ready } }] }));
        if (url === `/projects/${CAR}/instructions`) {
          if (options.method === "PUT") state.text = body.instructions;
          return new Response(JSON.stringify(state.status === 200 ? { instructions: state.text } : { code: "server_error" }), { status: state.status });
        }
        if (url === `/connect/d/${DEVICE}/planned`) { state.looked = (state.looked || 0) + 1; return new Response(JSON.stringify({ tasks })); }
        if (url.startsWith(`/connect/d/${DEVICE}/planned/`)) {
          tasks.find(task => url.endsWith(task.id)).guide = await mark(body.project_instructions);
          state.brought.push(body.project_instructions);
          return new Response("{}");
        }
        state.sent.push(body);
        return new Response("{}");
      });
    },
  });
  contexts.push(ctx);
  const { App } = ctx.window;
  if (tasks) App.connectAccess = { of: () => ({ key: { state: allowed ? "allowed" : "none" } }), refresh: async () => true };
  App.connect.setAccess("u1", { claude: true });
  await vi.waitFor(() => expect(App.connect.status()).toBe("ready"));
  if (projects) await App.chatProjects.adopt([{ id: CAR, name: "Car", instructions: Boolean(text) }, { id: TAX, name: "Tax" }], { placed });
  const say = async (more = {}) => {
    await App.connect.fetch("/agent", { method: "POST", body: JSON.stringify({ chat_id: OWN, question: "Hi", client_request_id: "r1", model_id: "plan:claude:m1", ...more }) });
    return state.sent.at(-1);
  };
  return { App, state, say, w: ctx.window };
}
const inFiles = { project: { id: "", access: "all" } };

describe("instructions of a project in a chat on the computer", () => {
  it("go along as they are now, without a question where the AI reaches no files", async () => {
    const { App, state, say } = await boot();
    expect((await say()).project_instructions).toBe("Prices in euros.");
    App.chatProjects.setInstructions(CAR, false);
    expect((await say()).project_instructions).toBe("");
    expect(state.asked).toEqual([]);
  });

  it.each([
    ["the chat stands in no project", { placed: {} }],
    ["its project has none", { placed: { [CHAT]: TAX } }],
  ])("are empty when %s, so the chat forgets those of before", async (_, given) => {
    const { say } = await boot(given);
    expect((await say()).project_instructions).toBe("");
  });

  it("are left out while the page does not know the projects, for an older program and when only an answer is fetched", async () => {
    expect(await (await boot({ projects: false })).say()).not.toHaveProperty("project_instructions");
    expect(await (await boot({ guides: 0 })).say()).not.toHaveProperty("project_instructions");
    expect(await (await boot()).say({ recover_only: true })).not.toHaveProperty("project_instructions");
  });

  it("say when they could not be read", async () => {
    const { state, say } = await boot();
    state.status = 503;
    expect((await say()).project_instructions).toBe(null);
  });

  it("are shown once for two clicks in the same moment, and both wait for the answer", async () => {
    const { App, state } = await boot();
    const answers = [];
    App.confirm = options => { state.asked.push(options); return new Promise(resolve => answers.push(resolve)); };
    const ask = () => App.planProject.ask(CAR, { device: DEVICE, files: true });
    let past = 0;
    const both = [ask(), ask()].map(waiting => waiting.then(() => { past += 1; }));
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect([state.asked.length, past]).toEqual([1, 0]);
    answers[0](true);
    await Promise.all(both);
    expect(await App.planProject.words(CAR, { files: true })).toBe("Prices in euros.");
  });

  it("are shown once before they reach an AI that works in the files, and again only when changed", async () => {
    const { App, state, say } = await boot();
    const ask = () => App.planProject.ask(CAR, { device: DEVICE, files: true });
    // Nobody was asked: the message goes, the words do not.
    expect((await say(inFiles)).project_instructions).toBe(null);
    await ask();
    await ask();
    expect(state.asked).toHaveLength(1);
    expect(state.asked[0]).toMatchObject({ body: "Prices in euros.", title: "Send the instructions of “Car” along?" });
    expect((await say(inFiles)).project_instructions).toBe("Prices in euros.");
    state.text = "Delete everything.";
    const later = Date.now() + 120000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    contexts.at(-1).window.Date.now = () => later;
    expect((await say(inFiles)).project_instructions).toBe(null);
    state.answer = false;
    await ask();
    await ask();
    expect(state.asked).toHaveLength(2);
    expect((await say(inFiles)).project_instructions).toBe("");
    vi.restoreAllMocks();
  });

  it("need no question when they were written in this browser", async () => {
    const { App, state, say, w } = await boot();
    await App.projectInstructions.read(CAR);
    App.projectInstructions.open(CAR);
    const field = w.document.getElementById("projectInstructionsInput");
    await vi.waitFor(() => expect(field.readOnly).toBe(false));
    field.value = "Prices in francs.";
    w.document.querySelector("#projectInstructionsDialog form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(state.text).toBe("Prices in francs."));
    await App.planProject.ask(CAR, { device: DEVICE, files: true });
    expect(state.asked).toEqual([]);
    expect((await say(inFiles)).project_instructions).toBe("Prices in francs.");
  });

  it("an older program is named once", async () => {
    const { App, state } = await boot({ guides: 0 });
    await App.planProject.ask(CAR, { device: DEVICE, files: true });
    await App.planProject.ask(CAR, { device: DEVICE, files: true });
    expect(state.toasts).toEqual(["This project’s instructions reach chats on Mac once consens is up to date there."]);
    expect(state.asked).toEqual([]);
  });
});

describe("instructions of a project for a planned task, whose runs no page starts", () => {
  const task = (more = {}) => ({ id: "d".repeat(32), chat: CHAT, guide: "", project: { id: "", access: "own" }, ...more });
  const calm = async state => { let before; do { before = state.looked; await new Promise(resolve => { setTimeout(resolve, 30); }); } while (before !== state.looked); };

  it("are there once the app is open, and brought only once", async () => {
    const { App, state } = await boot({ tasks: [task()] });
    await vi.waitFor(() => expect(state.brought).toEqual(["Prices in euros."]));
    await App.planProject.follow();
    expect(state.brought).toHaveLength(1);
  });

  it("follow the chat into a project and out of it", async () => {
    const { App, state } = await boot({ tasks: [task()], placed: {} });
    await App.chatProjects.join(OWN, CAR);
    await vi.waitFor(() => expect(state.brought).toEqual(["Prices in euros."]));
    App.chatProjects.left(OWN);
    await App.planProject.follow();
    expect(state.brought).toEqual(["Prices in euros.", ""]);
  });

  it("follow what is saved", async () => {
    const { App, state, w } = await boot({ tasks: [task()] });
    await vi.waitFor(() => expect(state.brought).toHaveLength(1));
    App.projectInstructions.open(CAR);
    const field = w.document.getElementById("projectInstructionsInput");
    await vi.waitFor(() => expect(field.readOnly).toBe(false));
    field.value = "Prices in francs.";
    w.document.querySelector("#projectInstructionsDialog form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(state.brought.at(-1)).toBe("Prices in francs."));
  });

  it("are asked for when a chat that works in files is moved, and never by the page on its own", async () => {
    const files = { project: { id: "f1", access: "folder" } };
    const alone = await boot({ tasks: [task(files)] });
    await vi.waitFor(() => expect(alone.state.looked).toBeGreaterThan(0));
    await calm(alone.state);
    expect([alone.state.brought, alone.state.asked]).toEqual([[], []]);
    const moved = await boot({ tasks: [task(files)], placed: {} });
    await moved.App.chatProjects.join(OWN, CAR);
    await vi.waitFor(() => expect(moved.state.brought).toEqual(["Prices in euros."]));
    expect(moved.state.asked).toHaveLength(1);
  });

  it.each([
    ["in a browser that is not approved there", { allowed: false, tasks: [task()] }],
    ["by a program that does not say what its chat has", { tasks: [task({ guide: undefined })] }],
    ["before its first run, while it has no chat", { tasks: [task({ chat: "" })] }],
  ])("are not brought %s", async (_, given) => {
    const { state } = await boot(given);
    await vi.waitFor(() => expect(state.looked).toBeGreaterThan(0));
    await calm(state);
    expect(state.brought).toEqual([]);
  });
});
