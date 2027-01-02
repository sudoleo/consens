import { expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const CHAT = "c".repeat(32), ID = "a".repeat(32), OTHER = "b".repeat(32);
const OWN = `pc_mac_${CHAT}`;
const task = (extra = {}) => ({ id: ID, source: "consens", name: "Report", model_id: "plan:claude:opus",
  chat: CHAT, when: { every: "daily" }, enabled: true, ...extra });
const report = { status: "completed", question: "Report", consensus: "Here it is.", created_at: "2026-12-29T08:00:00Z" };

async function boot({ tasks = [task()], chatId = OWN, watches = [], online = true } = {}) {
  const state = { tasks, watches, chatId, writes: [], reads: [], online };
  const { window, document } = loadScripts(["agent-watch", "connect", "plan-schedules", "plan-tasks", "thread-history"].map(name => `static/js/${name}.js`), {
    body: '<div id="threadHistory"></div><div id="threadAsk"><h2 class="visually-hidden"></h2><div class="thread-ask-bubble"></div></div>',
    before(w) {
      w.auth = { currentUser: { uid: "u", getIdToken: async () => "token" } };
      w.App = {
        runRegistry: { getSelectedConversationIdentity: () => ({ chatId: state.chatId }) },
        toast: vi.fn(), later: { load: vi.fn(async () => true) },
        withRequestDeadline: run => run(new AbortController().signal),
        connectAccess: { of: () => ({ key: { state: "allowed" } }), ready: vi.fn(async () => true), changes() {}, unproven: () => "" },
        connectKey: { sent: vi.fn(({ body }, send) => send(JSON.stringify(body))) },
      };
      w.fetch = async (url, { method = "GET", body, headers }) => {
        const reply = data => ({ ok: true, json: async () => structuredClone(data) });
        if (url === "/agent/connect") return reply({ devices: [{ id: "mac", online: state.online, schedules: 3 }, { id: "other", online: true, schedules: 3 }] });
        if (method === "GET") {
          state.reads.push(url);
          if (url === "/connect/d/mac/planned") return reply({ tasks: state.tasks });
          if (url === `/agent/watches?chat_id=${CHAT}`) return reply({ watches: state.watches });
        }
        state.writes.push([method, url, body && JSON.parse(body), headers.Authorization]);
        if (method === "PATCH") return reply({ task: Object.assign(state.tasks.find(item => url.endsWith(item.id)), JSON.parse(body)) });
        const watch = state.watches.find(item => url.includes(item.id));
        return reply({ watch: Object.assign(watch, { status: url.endsWith("/pause") ? "paused" : "active" }) });
      };
    },
  });
  const app = window.App;
  app.connect.setAccess("u", { claude: true });
  await app.connect.load();
  const { frame } = app.connect.stream("/agent", { chat_id: OWN, model_id: "plan:claude:opus" });
  const turn = (id = ID, extra = {}) => frame("final", { chat_id: CHAT, turn: { ...report, turn_id: id,
    agent_settings: { planned: { task: id, ignored: true }, ...extra } } }).turn;
  const show = data => app.followup.markWatchRun(document.getElementById("threadAsk"), data, state.chatId);
  const control = () => document.querySelector(".thread-schedule-toggle");
  return { app, window, document, state, show, turn, control };
}

it("pauses only the reported task and resumes with the computer's approval and signature", async () => {
  const { app, state, show, turn, control } = await boot({ tasks: [task({ id: OTHER }), task()] });
  show(turn());
  await vi.waitFor(() => expect(control()?.textContent).toBe("Pause schedule"));
  expect(control().closest('[aria-hidden="true"]')).toBeNull();
  expect(state.reads).toEqual(["/connect/d/mac/planned"]);
  control().click();
  control().click();
  await vi.waitFor(() => expect(control()?.textContent).toBe("Resume schedule"));
  expect(state.writes).toEqual([["PATCH", `/connect/d/mac/planned/${ID}`, { enabled: false }, "Bearer token"]]);
  expect(app.connectKey.sent).not.toHaveBeenCalled();
  control().click();
  await vi.waitFor(() => expect(control()?.textContent).toBe("Pause schedule"));
  expect(app.connectAccess.ready).toHaveBeenCalledWith("mac");
  expect(app.connectKey.sent).toHaveBeenCalledTimes(1);
  expect(state.writes[1]).toEqual(["PATCH", `/connect/d/mac/planned/${ID}`, { sign_in: ".", enabled: true }, "Bearer token"]);
  expect(state.tasks[0].enabled).toBe(true);
});

it("keeps one action on the latest report after a reply and drops it when the task moves", async () => {
  const { app, state, show, turn, control, document } = await boot();
  app.followup.renderStoredTurns([{ ...turn(), turn_id: "first" }, { ...turn(), turn_id: "last" }], { chatId: OWN });
  show(null);
  await vi.waitFor(() => expect(control()?.closest("article").dataset.turnId).toBe("last"));
  expect(document.querySelectorAll(".thread-schedule-toggle")).toHaveLength(1);
  state.tasks[0].chat = OTHER;
  control().click();
  await vi.waitFor(() => expect(control()).toBeNull());
  expect(state.writes).toEqual([]);
});

it("never guesses from the chat or text for unrelated, one-time, ambiguous or unavailable tasks", async () => {
  const { app, state, show, turn, control } = await boot();
  show(turn("not-an-id"));
  show(turn(ID, { fixing: {} }));
  expect(app.later.load).not.toHaveBeenCalled();
  for (const tasks of [
    [task({ id: OTHER })], [task({ chat: OTHER })], [task(), task()], [task({ source: "claude_app" })],
    [task({ when: { every: "once" } })], [task({ over: true })], [task({ model_id: "plan:chatgpt:x" })],
    [task({ off: "account_changed", enabled: false })], [task({ when: { every: "unknown" } })],
  ]) {
    state.tasks = tasks;
    await app.planSchedules.loadOwn("mac", { force: true });
    show(turn());
    await new Promise(setImmediate);
    expect(control()).toBeNull();
  }
  expect(state.writes).toEqual([]);
});

it("ignores an offline copy and a stale Pause even when the computer comes back", async () => {
  const { app, state, window, show, turn, control } = await boot({ online: false });
  window.localStorage.setItem("consensio.planSchedules.v1", JSON.stringify({ uid: "u", devices: { mac: { own: [task()], ownAt: Date.now() } } }));
  show(turn());
  await new Promise(setImmediate);
  expect(control()).toBeNull();
  expect(state.reads).toEqual([]);
  state.online = true;
  await app.connect.load({ force: true });
  await vi.waitFor(() => expect(control()?.textContent).toBe("Pause schedule"));
  state.tasks[0].enabled = false;
  control().click();
  await vi.waitFor(() => expect(control()?.textContent).toBe("Resume schedule"));
  expect(state.writes).toEqual([]);
  expect(app.toast).toHaveBeenCalledWith({ message: "The schedule may have changed. Check it in Scheduled." });
});

it("cannot resume after denial or a change of chat or account during approval", async () => {
  const { app, state, window, show, turn, control } = await boot({ tasks: [task({ enabled: false })] });
  show(turn());
  await vi.waitFor(() => expect(control()?.textContent).toBe("Resume schedule"));
  app.connectAccess.ready.mockResolvedValueOnce(false).mockImplementationOnce(async () => { state.chatId = OTHER; return true; });
  for (let i = 0; i < 2; i++) {
    control().click();
    await vi.waitFor(() => expect(control().disabled).toBe(false));
  }
  state.chatId = OWN;
  app.connectAccess.ready.mockImplementationOnce(async () => {
    window.auth.currentUser.uid = "other";
    app.agentWatch.resetSession();
    return true;
  });
  control().click();
  await new Promise(setImmediate);
  expect(control()).toBeNull();
  expect(app.connectAccess.ready).toHaveBeenCalledTimes(3);
  expect(state.writes).toEqual([]);
});

it("uses the account's exact repeating Watch and never carries its action to a different report", async () => {
  const watch = { id: ID, chat_id: CHAT, interval: "daily", status: "active" };
  const { state, show, control } = await boot({ chatId: CHAT, watches: [{ ...watch, id: OTHER }, watch] });
  const run = watch_id => ({ ...report, agent_settings: { watch_run: { watch_id } } });
  show(run(ID));
  await vi.waitFor(() => expect(control()?.textContent).toBe("Pause schedule"));
  control().click();
  await vi.waitFor(() => expect(control()?.textContent).toBe("Resume schedule"));
  control().click();
  await vi.waitFor(() => expect(control()?.textContent).toBe("Pause schedule"));
  expect(state.writes).toEqual(["pause", "resume"].map(action => ["POST", `/agent/watches/${ID}/${action}`, undefined, "Bearer token"]));
  show(run("unrelated"));
  await new Promise(setImmediate);
  expect(control()).toBeNull();
  show(null);
  expect(control()).toBeNull();
});
