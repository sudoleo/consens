// "Continue at 14:00" on the card and in Tasks (static/js/plan-later.js): what it says, where it is offered, what one click sends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const CHAT = "pc_mac_1";
const NOON = new Date(2026, 11, 25, 12).getTime();
const HOUR = 3600000;
const iso = (hours) => new Date(NOON + hours * HOUR).toISOString();
const CARD = { title: "Usage limit reached", body: "Used up.", actions: [{ href: "https://x", label: "Manage usage" }, ["ask-consens", "Ask a consens model"]] };

let ctx;
beforeEach(() => { vi.useFakeTimers({ now: NOON, toFake: ["Date"] }); });
afterEach(() => { ctx.dom.window.close(); vi.useRealTimers(); });

const TURN = "b".repeat(32);
function boot({ device = {}, temporary = false, goesOn = null, kept = null } = {}) {
  const state = { task: null, goesOn, refresh: vi.fn(async () => true), ask: vi.fn(async () => ({})), request: vi.fn(async () => ({})), listener: null, load: vi.fn(), changed: vi.fn(), drawn: vi.fn() };
  ctx = loadScripts(["static/js/plan-later.js"], {
    before(win) {
      win.Date = Date;
      if (kept) win.localStorage.setItem("consensio.planLeft.v1", kept);
      win.App = {
        t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
        toast: vi.fn(), showPopup: vi.fn(), runRegistry: { renderVisible: state.drawn },
        format: { time: (at) => new Date(at).toTimeString().slice(0, 5), weekday: () => "Monday", date: () => "Jan 9" },
        connect: { user: () => "u1", subscribe: (listener) => { state.changedListener = listener; }, PROVIDERS: { claude: { name: "Claude" }, chatgpt: { name: "ChatGPT" } }, chat: () => ({ device: "mac", chat: "1" }), devices: () => [{ id: "mac", online: true, later: true, ...device }],
          isTemporary: () => temporary, chatComputer: () => "MacBook", deviceName: () => "MacBook", author: () => "claude", signs: () => true, ask: state.ask, request: state.request, load: state.load, changed: state.changed },
        connectAccess: { of: () => ({ goesOn: state.goesOn, key: { state: "allowed" } }), refresh: state.refresh, unproven: (_, code) => (code === "device_unknown" ? "Allow this device first." : "") },
        connectTasks: { get: () => state.task, all: () => (state.task ? [state.task] : []), canResume: () => false, subscribe: (listener) => { state.listener = listener; } },
      };
    },
  });
  const { App } = ctx.window;
  return { ...state, state, App, later: App.planLater, card: (more, plan = "claude") => App.planLater.shown(CARD, { code: "limit_reached", plan, resets_at: iso(2), ...more }, CHAT) };
}
const names = (card) => card.actions.map((action) => (Array.isArray(action) ? action[1] : action.label));

describe("App.planLater", () => {
  it("says why the computer did not take it, and a general word only where nobody knows", async () => {
    const { state, App } = boot();
    App.connect.card = ({ code, plan }, { device }) => (code === "signed_out" && plan === "claude" && device === "mac" ? { title: "Claude is signed out" } : null);
    for (const [code, words] of [["signed_out", "Claude is signed out"], ["device_unknown", "Allow this device first."], ["odd", "Your computer couldn’t do that. Try again."]]) {
      state.ask.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      await App.planLater.order(CHAT, TURN);
      expect(App.showPopup).toHaveBeenLastCalledWith(words);
    }
  });

  it("offers to go on, with the hour and the day it is not today", () => {
    const { card } = boot();
    expect(names(card())).toEqual(["Continue at 14:00", "Manage usage", "Ask a consens model"]);
    expect(names(card({ resets_at: iso(24) }))[0]).toBe("Continue tomorrow at 12:00");
    expect(names(card({ resets_at: iso(72) }))[0]).toBe("Continue on Monday at 12:00");
    expect(names(card({ resets_at: iso(24 * 9) }))[0]).toBe("Continue on Jan 3, 2027 at 12:00");
    // OpenAI wants the way to its own page first.
    expect(names(card({}, "chatgpt"))).toEqual(["Manage usage", "Continue at 14:00", "Ask a consens model"]);
  });

  it("offers nothing where nobody knows the time, it is over, or the computer cannot", () => {
    const { card } = boot();
    for (const more of [{ resets_at: undefined }, { resets_at: "soon" }, { resets_at: iso(-1) }]) expect(card(more)).toBeNull();
    for (const plan of ["claude", "chatgpt"]) {
      for (const code of ["provider_busy", "signed_out"]) expect(card({ code }, plan)).toBeNull();
    }
    for (const options of [{ device: { later: false } }, { device: { online: false } }, { temporary: true }]) {
      ctx.dom.window.close();
      expect(boot(options).card(), JSON.stringify(options)).toBeNull();
    }
  });

  it("says that it goes on, and lets that be taken back", async () => {
    const { card, state, later, request } = boot();
    state.task = { id: CHAT, state: "later", later: NOON + 2 * HOUR, lapsed: "" };
    expect(card()).toMatchObject({ title: "Continues at 14:00", body: "Your Claude plan is free again then. The chat continues once, if MacBook is on and connected." });
    expect(names(card())).toEqual(["Don’t continue", "Ask a consens model", "Manage usage"]);
    expect(later.line(state.task)).toBe("Continues at 14:00");
    expect(later.button(state.task).label).toBe("Don’t continue");
    await later.button(state.task).run(CHAT);
    expect(request).toHaveBeenCalledWith("DELETE", "/connect/d/mac/agent/chats/1/later");
    // The card is on the page already.
    state.changed.mockClear();
    state.listener({});
    state.listener({});
    expect(state.changed).toHaveBeenCalledOnce();
    expect(state.drawn).toHaveBeenCalledOnce();
  });

  it("does not go on by itself once the conversation went on elsewhere, and says so where that cannot be told there", async () => {
    const { state, App, later, request } = boot();
    App.toast = vi.fn();
    await later.leave(CHAT);
    expect(request).not.toHaveBeenCalled();
    // A switch may be on there that the page has not heard of (check_fixer.mjs left), and what was ordered ahead as well.
    for (const last of [{ status: "completed", id: TURN }, { status: "failed", id: TURN, agent_failure: { code: "limit_reached" } }]) {
      request.mockClear();
      await later.leave(CHAT, last);
      expect(request.mock.calls).toEqual([["DELETE", `/connect/d/mac/agent/chats/1/later?turn=${TURN}&moved=1`]]);
    }
    state.task = { id: CHAT, state: "later", later: NOON + 2 * HOUR, lapsed: "" };
    await later.leave(CHAT);
    expect(request).toHaveBeenLastCalledWith("DELETE", "/connect/d/mac/agent/chats/1/later");
    expect(App.toast).not.toHaveBeenCalled();
    request.mockRejectedValueOnce(new Error("offline"));
    await later.leave(CHAT);
    expect(App.toast.mock.calls[0][0]).toMatchObject({ message: "The earlier chat still continues on MacBook at 14:00.", action: { label: "Open that chat" } });
  });

  it("takes it back as soon as a computer that was away is there, also after a reload", async () => {
    const stopped = { status: "failed", id: TURN, agent_failure: { code: "limit_reached", resets_at: iso(2) } };
    const away = boot({ device: { online: false } });
    away.App.toast = vi.fn();
    away.request.mockRejectedValue(Object.assign(new Error("offline"), { status: 503 }));
    await away.later.leave(CHAT, stopped);
    expect(away.App.toast, "nobody knows whether it goes on").not.toHaveBeenCalled();
    away.state.goesOn = true;
    await away.later.leave(CHAT, stopped);
    expect(away.App.toast.mock.calls[0][0].message).toBe("The earlier chat still continues on MacBook at 14:00.");
    vi.setSystemTime(NOON + 3 * HOUR);
    await away.later.leave(CHAT, stopped);
    expect(away.App.toast.mock.calls[1][0].message).toBe("The earlier chat still continues once MacBook is on.");
    const kept = ctx.window.localStorage.getItem("consensio.planLeft.v1");
    expect(JSON.parse(kept)).toMatchObject({ uid: "u1", chats: { [CHAT]: { turn: TURN } } });
    ctx.dom.window.close();

    const back = boot({ kept });
    await vi.waitFor(() => expect(ctx.window.localStorage.getItem("consensio.planLeft.v1")).toContain('"chats":{}'));
    expect(back.request.mock.calls).toEqual([["DELETE", `/connect/d/mac/agent/chats/1/later?turn=${TURN}&moved=1`]]);
    // Somebody else on this browser takes back nothing.
    ctx.dom.window.close();
    const other = boot({ kept: kept.replace("u1", "u2") });
    other.state.changedListener();
    expect(other.request).not.toHaveBeenCalled();
  });

  it("asks a computer that is away less and less often and then no more, until it is back or the page is looked at again", async () => {
    vi.useFakeTimers({ now: NOON, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { App, later, request, state } = boot({ device: { online: false } });
    App.toast = vi.fn();
    const page = ctx.window.document;
    let seen = "visible";
    Object.defineProperty(page, "visibilityState", { get: () => seen });
    const look = (state) => { seen = state; page.dispatchEvent(new ctx.window.Event("visibilitychange")); };
    request.mockRejectedValue(Object.assign(new Error("offline"), { status: 503 }));
    await later.leave(CHAT, { status: "failed", id: TURN, agent_failure: { code: "limit_reached" } });
    const asked = async (ms) => { request.mockClear(); await vi.advanceTimersByTimeAsync(ms); return request.mock.calls.length; };
    expect(await asked(95000), "after 3, 9, 21, 45 and 93 s").toBe(5);
    expect(await asked(24 * HOUR)).toBe(0);
    // Whatever else changes on the page begins nothing anew.
    state.changedListener();
    expect(await asked(HOUR)).toBe(0);
    look("hidden");
    expect(await asked(HOUR)).toBe(0);
    look("visible");
    expect(request, "at once").toHaveBeenCalledOnce();
    expect(await asked(9500), "after 3 and 9 s").toBe(2);
    look("hidden");
    expect(await asked(HOUR)).toBe(0);
    // Back while a question still hangs: that one fails, the next one arrives.
    let fail;
    request.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const comes = () => ctx.window.dispatchEvent(new ctx.window.Event("consensio:computer-changed"));
    comes();
    request.mockResolvedValue({});
    comes();
    fail(Object.assign(new Error("offline"), { status: 503 }));
    expect(await asked(HOUR)).toBe(1);
    comes();
    expect(await asked(HOUR), "nothing is left to take back").toBe(0);
  });

  it("takes it back from a computer that comes back long after the last question", async () => {
    vi.useFakeTimers({ now: NOON, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { App, later, request } = boot({ device: { online: false } });
    App.toast = vi.fn();
    request.mockRejectedValue(Object.assign(new Error("offline"), { status: 503 }));
    await later.leave(CHAT, { status: "failed", id: TURN, agent_failure: { code: "limit_reached" } });
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(request, "the first one and five more").toHaveBeenCalledTimes(6);
    request.mockReset().mockResolvedValue({});
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:computer-changed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request.mock.calls).toEqual([["DELETE", `/connect/d/mac/agent/chats/1/later?turn=${TURN}&moved=1`]]);
    expect(ctx.window.localStorage.getItem("consensio.planLeft.v1")).toContain('"chats":{}');
  });

  it("tells a computer that was away that the conversation left, also where nothing was to go on", async () => {
    const { App, later, request, state } = boot({ device: { online: false } });
    App.toast = vi.fn();
    request.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 503 }));
    await later.leave(CHAT, { status: "completed", id: TURN });
    expect(App.toast).not.toHaveBeenCalled();
    request.mockClear();
    App.connect.devices = () => [{ id: "mac", online: true }];
    state.changedListener();
    await vi.waitFor(() => expect(ctx.window.localStorage.getItem("consensio.planLeft.v1")).toContain('"chats":{}'));
    expect(request.mock.calls).toEqual([["DELETE", `/connect/d/mac/agent/chats/1/later?turn=${TURN}&moved=1`]]);
  });

  it("says nothing of going on where the computer only had no room to write it down, and tells it again", async () => {
    const { App, later, request, state } = boot();
    App.toast = vi.fn();
    state.task = { id: CHAT, state: "later", later: NOON + 2 * HOUR, lapsed: "" };
    request.mockRejectedValueOnce(Object.assign(new Error("full"), { status: 500, code: "disk_full" }));
    await later.leave(CHAT, { status: "failed", id: TURN, agent_failure: { code: "limit_reached" } });
    expect(App.toast).not.toHaveBeenCalled();
    request.mockClear();
    state.changedListener();
    await vi.waitFor(() => expect(ctx.window.localStorage.getItem("consensio.planLeft.v1")).toContain('"chats":{}'));
    expect(request.mock.calls).toEqual([["DELETE", `/connect/d/mac/agent/chats/1/later?turn=${TURN}&moved=1`]]);
  });

  it("reads the chat on the page anew once it went on or did not, and no other", () => {
    const { state, App } = boot();
    App.agentChat = { openChat: () => CHAT };
    App.bookmarkUi = { refresh: vi.fn() };
    const now = (task) => { state.task = task && { id: CHAT, later: 0, lapsed: "", ...task }; state.listener({}); return App.bookmarkUi.refresh.mock.calls.length; };
    expect(now({ state: "later", later: NOON + HOUR })).toBe(0);
    expect(now(null), "taken back").toBe(0);
    now({ state: "later", later: NOON + HOUR });
    expect(now({ state: "running" })).toBe(1);
    now({ state: "later", later: NOON + HOUR });
    expect(now({ state: "failed", lapsed: "late" })).toBe(2);
    App.agentChat.openChat = () => "another";
    now({ state: "later", later: NOON + HOUR });
    expect(now({ state: "running" })).toBe(2);
  });

  it("lets it be ordered ahead once somebody has clicked, where the computer can", async () => {
    const { card, state, later, ask, refresh, App } = boot({ device: { ahead: true }, goesOn: false });
    expect(names(card()), "not before the first click").not.toContain("Always continue by itself");
    state.task = { id: CHAT, state: "later", later: NOON + 2 * HOUR, lapsed: "" };
    expect(names(card())).toEqual(["Don’t continue", "Ask a consens model", "Always continue by itself", "Manage usage"]);
    // By itself only what is free again within a day goes on (later.mjs near).
    state.task = { ...state.task, later: NOON + 24 * HOUR };
    expect(names(card())).toContain("Always continue by itself");
    state.task = { ...state.task, later: NOON + 24 * HOUR + 60000 };
    expect(names(card())).toEqual(["Don’t continue", "Ask a consens model", "Manage usage"]);
    state.task = { ...state.task, later: NOON + 2 * HOUR };
    refresh.mockImplementation(async () => { state.goesOn = true; });
    App.lang = "de";
    await later.always("mac", true);
    expect(ask).toHaveBeenCalledWith("mac", "POST", "/later", { auto: true, lang: "de" }, { sign: true });
    expect(App.toast.mock.calls[0][0].message).toMatch(/MacBook now continue by themselves after a limit/);
    expect(names(card())).toEqual(["Don’t continue", "Ask a consens model", "Manage usage"]);
    for (const [device, goesOn] of [[{ ahead: false }, false], [{ ahead: true }, null]]) {
      ctx.dom.window.close();
      const other = boot({ device, goesOn });
      other.state.task = state.task;
      expect(names(other.card())).toEqual(["Don’t continue", "Ask a consens model", "Manage usage"]);
    }
  });

  it("says of one nobody clicked that it was set for the computer, and why it ended", () => {
    const { card, state, later } = boot({ device: { ahead: true }, goesOn: true });
    state.task = { id: CHAT, state: "later", later: NOON + 2 * HOUR, lapsed: "", auto: true };
    expect(card()).toMatchObject({ title: "Continues at 14:00", body: "Your Claude plan is free again then. The chat continues by itself, as you set it for MacBook, if that is on and connected." });
    expect(names(card())).toEqual(["Don’t continue", "Ask a consens model", "Manage usage"]);
    state.task = null;
    expect(card({ lapsed: "often" }).body).toMatch(/^It continued by itself several times/);
    expect(names(card({ lapsed: "idle" }))[0]).toBe("Continue at 14:00");
    expect(later.line({ state: "failed", lapsed: "idle" })).toMatch(/before anything was done/);
  });

  it("has a row in Settings that turns it on and off", async () => {
    const { state, later, ask, App } = boot({ device: { ahead: true }, goesOn: false });
    const row = () => later.row({ id: "mac" }, { switchRow: (_, name, label, note, on, run) => ({ name, label, on, run }) });
    expect(row()).toMatchObject({ name: "later", label: "Continue after a limit", on: false });
    ask.mockRejectedValueOnce(Object.assign(new Error("no"), { code: "device_unknown" }));
    await row().run(true);
    expect(App.toast).toHaveBeenCalledWith({ message: "Allow this device first.", tone: "error" });
    App.toast.mockClear();
    await row().run(true);
    expect(App.toast, "the switch itself says it").not.toHaveBeenCalled();
    state.goesOn = true;
    expect(row().on).toBe(true);
    row().run(false);
    // Less needs nobody's signature.
    await vi.waitFor(() => expect(ask).toHaveBeenLastCalledWith("mac", "POST", "/later", { auto: false, lang: "en" }, { sign: false }));
    state.goesOn = null;
    expect(row()).toBeNull();
  });

  it("offers nothing for what runs at set times: it has its next one", () => {
    const { card, later } = boot();
    expect(card({ planned: true })).toBeNull();
    const task = { id: CHAT, state: "failed", turn: "t1", code: "limit_reached", plan: "claude", resets_at: iso(2) };
    expect(later.button(task)).not.toBeNull();
    expect(later.button({ ...task, planned: true })).toBeNull();
  });

  it("says why it did not, and offers it anew", () => {
    const { card, later } = boot();
    expect(card({ lapsed: "late" })).toMatchObject({ body: "It was due to continue, but MacBook was off or not connected. Used up." });
    expect(card({ lapsed: "account", resets_at: iso(-1) }).actions).toEqual(CARD.actions);
    expect(card({ lapsed: "made up", resets_at: iso(-1) })).toBeNull();
    expect(later.line({ state: "failed", lapsed: "access", device: "mac" })).toBe("It didn’t continue, because this chat’s access on MacBook has changed.");
    expect(later.line({ state: "failed", lapsed: "folder", device: "mac" })).toBe("It didn’t continue, because this chat’s folder on MacBook was moved, deleted or replaced.");
    expect(later.line({ state: "failed", lapsed: "" })).toBe("");
  });

  it("sends one order for a click, and asks again how things stand where it is too late", async () => {
    const { later, ask, load, App } = boot();
    let go;
    ask.mockImplementationOnce(() => new Promise((resolve) => { go = resolve; }));
    const task = { id: CHAT, state: "failed", turn: "t1", code: "limit_reached", plan: "claude", resets_at: iso(2) };
    const { label, run } = later.button(task);
    expect(label).toBe("Continue at 14:00");
    const first = run(CHAT);
    await run(CHAT);
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0]).toEqual(["mac", "POST", "/agent/chats/1/later", { turn: "t1", question: "Continue.", timezone: expect.any(String), check: undefined }, { sign: true }]);
    go();
    await first;
    ask.mockRejectedValueOnce(Object.assign(new Error("no"), { code: "free_again" }));
    await run(CHAT);
    expect(load).toHaveBeenCalledWith({ force: true });
    expect(App.showPopup).toHaveBeenCalledWith("The plan is free again. You can continue right away.");
  });
});
