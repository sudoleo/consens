// "Nearly used up", said once per window (static/js/low-limit.js), with the numbers the ring shows (sidebar-quota.js, limits.js, token-budget.js).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const NOW = Date.UTC(2026, 11, 25, 12);
const HOUR = 3600000;
const iso = (hours) => new Date(NOW + hours * HOUR).toISOString();

let ctx;
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
afterEach(() => { ctx.dom.window.close(); vi.useRealTimers(); });

function boot({ kept = null, online = true } = {}) {
  const page = { pick: null, five: { left: 0.6, at: iso(2) }, week: { left: 0.6, at: iso(50) }, toasts: [], showing: null, open: vi.fn() };
  const usage = () => [["five_hour", page.five], ["seven_day", page.week]].map(([window, { left, at }]) => ({ window, share: left, left: `${Math.round(left * 100)}%`,
    resetsAt: at, over: Date.parse(at) <= Date.now(), full: `Full again ${at.slice(11, 16)}` }));
  ctx = loadScripts(["static/js/token-budget.js", "static/js/limits.js", "static/js/sidebar-quota.js", "static/js/quota-panel.js", "static/js/low-limit.js"], {
    body: '<div class="sidebar-settings"><button id="quotaTrigger" hidden><svg><circle id="quotaRingArc"/></svg></button></div>',
    before(w) {
      w.Date = Date;
      if (kept) w.localStorage.setItem("consensio:low-limits", kept);
      w.auth = { currentUser: { uid: "u1" } };
      const toast = Object.assign((options) => {
        page.toasts.push(options);
        return { update: vi.fn(changes => Object.assign(options, changes)), cancel: vi.fn(() => { options.closed = true; }) };
      }, { current: () => page.showing });
      w.App = { runMode: { effective: () => "agent" }, toast, usageLimit: { openLimits: page.open },
        connect: { PROVIDERS: { claude: { name: "Claude" }, chatgpt: { name: "ChatGPT" } }, allowed: () => [], status: () => "ready", composer: () => page.pick, usage,
          devices: () => [{ id: "mac", online, lastSeen: "", providers: { claude: { state: "ready", usage: usage(), usageAt: new Date().toISOString() } } }] } };
    },
  });
  const { window: w } = ctx;
  let revision = 0;
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  return { page, w, said: () => page.toasts.map((toast) => toast.message),
    async day(share) { revision += 1; w.App.tokenBudget.apply({ limit: 1000000, used: Math.round(1000000 * (1 - share)), remaining: Math.round(1000000 * share), revision, day: new Date().toISOString().slice(0, 10) }); await settle(); },
    async plan(share, at = iso(2)) { page.pick = { plan: "claude", device: "mac" }; page.five = { left: share, at }; w.App.sidebarQuota.sync(); await settle(); } };
}

describe("App.lowLimit", () => {
  it("says it once for today's allowance, however far it falls, and anew the next day", async () => {
    const { day, said, page } = boot();
    await day(0.3); await day(0.11);
    expect(said()).toEqual([]);
    await day(0.09);
    expect(page.toasts[0].heading).toBe("consens.io · Daily allowance");
    expect(said()).toEqual([expect.stringMatching(/^9% left · Full again at \d\d:\d\d$/)]);
    page.toasts[0].action.onAction();
    expect(page.open).toHaveBeenCalledOnce();
    await day(0.04);
    expect(said()).toEqual([expect.stringMatching(/^4% left/)]);
    await day(0);
    expect(page.toasts[0].closed).toBe(true);
    vi.setSystemTime(NOW + 13 * HOUR);
    await day(0.08);
    expect(said()).toHaveLength(2);
  });

  it("says it the same way for a window of the user's plan, once although its time differs by moments", async () => {
    const { plan, said, page } = boot();
    await plan(0.1);
    expect(page.toasts[0].heading).toBe("Claude · 5-hour limit");
    await plan(0.05, new Date(NOW + 2 * HOUR + 4000).toISOString());
    expect(said()).toEqual(["5% left · Full again 14:00"]);
    await plan(0.7);
    vi.setSystemTime(NOW + 2.1 * HOUR);
    await plan(0.07, iso(7));
    expect(said()).toHaveLength(2);
  });

  it("dismisses a weekly notice as soon as the user switches plans", async () => {
    const { plan, day, page } = boot();
    page.week.left = 0.06;
    await plan(0.55);
    expect(page.toasts[0]).toMatchObject({ heading: "Claude · Weekly limit", message: "6% left · Full again 14:00" });
    page.pick = null;
    await day(0.88);
    expect(page.toasts[0].closed).toBe(true);
    await plan(0.55);
    expect(page.toasts).toHaveLength(1);
  });

  it("does not show the previous plan when lazy loading finishes after switching", async () => {
    const { plan, day, page, w } = boot();
    const pending = Promise.withResolvers(), lowLimit = w.App.lowLimit;
    w.App.lowLimit = { tell: () => null };
    w.App.later = { ready: name => name !== "low-limit", load: vi.fn(() => pending.promise) };
    await plan(0.06);
    expect(w.App.later.load).toHaveBeenCalledOnce();
    page.pick = null;
    await day(0.8);
    w.App.lowLimit = lowLimit;
    pending.resolve();
    await pending.promise;
    expect(page.toasts).toEqual([]);
  });

  it("speaks only of what answers the next message", async () => {
    const { day, plan, said } = boot();
    await plan(0.6);
    await day(0.05);
    expect(said()).toEqual([]);
  });

  it("does not say it again after a reload", async () => {
    const { plan, said } = boot({ kept: JSON.stringify({ "claude:device:mac:five_hour": NOW + 2 * HOUR }) });
    await plan(0.05);
    expect(said()).toEqual([]);
  });

  it("says nothing with old numbers, and lets another line stand", async () => {
    const away = boot({ online: false });
    await away.plan(0.05);
    expect(away.said()).toEqual([]);
    ctx.dom.window.close();
    const { plan, page, said } = boot();
    page.showing = {};
    await plan(0.05);
    expect(said()).toEqual([]);
    page.showing = null;
    await plan(0.05);
    expect(said()).toHaveLength(1);
  });
});
