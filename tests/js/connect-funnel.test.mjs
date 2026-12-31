import { it, expect, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

function boot() {
  const events = [];
  const { window: w } = loadScripts(["static/js/app-core.js", "static/js/analytics-opt-out.js", "static/js/connect-funnel.js",
    "static/js/connect-account.js"], { before(w) {
      Object.defineProperty(w, "screen", { value: { width: 1440, height: 900 } });
      Object.defineProperty(w.navigator, "platform", { value: "Win32" });
      w.auth = { currentUser: { uid: "u", email: "private@privaterelay.appleid.com" } };
      w.fetch = vi.fn(async () => ({}));
      w.trackUmamiEvent = (name, data) => {
        events.push([name, data]);
        return w.consensioBeforeSend("event", { name, data, url: "/app#secret", referrer: "/private", title: "a question" });
      };
    } });
  const a = w.App;
  a.connect = { owns: id => id?.startsWith("plan:") };
  const answer = (status, id = "plan:claude:pro#private") => a.trackAnswer({
    metadata: {}, config: { executionMode: "agent", agentSettings: { model_id: id } }
  }, status);
  const sent = () => w.fetch.mock.calls.map(([, options]) => JSON.parse(options.body));
  return { w, a, events, answer, sent, f: a.connectFunnel };
}

it("counts each step once and waits for a successful own-plan answer, even after closing the finished setup", () => {
  const { a, f, events, answer, sent, w } = boot();
  answer("ok");
  f.step("opened");
  f.step("plan_chosen");
  w.auth.currentUser = { uid: "u" };
  f.step("plan_chosen");
  f.step("download");
  f.step("computer_connected");
  f.step("computer_connected");
  for (const step of ["access_decided", "provider_ready", "setup_done"]) f.step(step);
  f.close();
  answer("partial");
  answer("failed");
  answer("ok", "not-an-own-plan");
  answer("ok");
  answer("ok");
  expect(sent()).toEqual(["opened", "plan_chosen", "download", "computer_connected", "access_decided", "provider_ready",
    "setup_done", "first_answer"].map(step => ({ system: "windows", step })));
  expect(events.filter(([name]) => name === "app_connect_computer")).toHaveLength(1);
  expect(w.fetch.mock.calls[0][1]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", keepalive: true });
});

it("limits exits to a last known step and a category, resets on reopen and ignores foreign accounts", () => {
  const { w, f, sent } = boot();
  f.step("opened");
  f.step("line");
  f.step("name@example.com");
  f.error("pairing");
  f.error("/Users/private");
  f.close();
  f.close();
  expect(sent().at(-1)).toEqual({ system: "windows", step: "line", error: "pairing" });
  expect(sent()).toHaveLength(3);
  f.step("opened");
  w.auth.currentUser = { uid: "other" };
  f.step("setup_done");
  expect(sent()).toHaveLength(4);
  expect(JSON.stringify(sent())).not.toMatch(/private|@|uid/);
});

it.each(["dnt", "gpc", "operator", "optOut", "bot"])("no count for %s", reason => {
  const { w, f, sent } = boot();
  if (reason === "operator") w.consensioAnalytics.excludeOperator();
  if (reason === "optOut") w.localStorage.setItem("umami.disabled", "1");
  if (reason === "dnt") Object.defineProperty(w.navigator, "doNotTrack", { value: "1" });
  if (reason === "gpc") Object.defineProperty(w.navigator, "globalPrivacyControl", { value: true });
  if (reason === "bot") Object.defineProperty(w.navigator, "webdriver", { value: true });
  f.step("opened");
  f.close();
  expect(sent()).toEqual([]);
});

it("never breaks setup when the tracker throws", () => {
  const { w, answer, f } = boot();
  w.trackUmamiEvent = () => { throw Error("offline"); };
  expect(() => { f.step("opened"); f.step("plan_chosen"); f.step("setup_done"); f.close(); answer("ok"); }).not.toThrow();
});

it("shows the current full relay address, switches by click only and replaces it on account change", () => {
  const { w, a } = boot();
  a.switchConnectAccount = vi.fn();
  const dialog = w.document.createElement("dialog"), sheet = w.document.createElement("div");
  dialog.append(sheet);
  a.connectAccount.attach(dialog, sheet);
  expect(sheet.textContent).toContain("private@privaterelay.appleid.com");
  expect(a.switchConnectAccount).not.toHaveBeenCalled();
  sheet.querySelector("button").click();
  expect(a.switchConnectAccount).toHaveBeenCalledOnce();
  w.auth.currentUser = { uid: "other", email: "new@example.test" };
  w.dispatchEvent(new w.Event("consensio:auth-state"));
  expect(sheet.textContent).toContain("new@example.test");
  expect(sheet.textContent).not.toContain("privaterelay");
});

it("leaves missing values blank in the admin report and shows the reason for an exit", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("static/js/admin.js", "utf8");
  const { window } = loadScripts([], { body: readFileSync("templates/admin.html", "utf8") });
  window.eval(source.slice(source.indexOf("function renderConnectFunnel("), source.indexOf("async function loadOverview()")) +
    ';renderConnectFunnel({windows:{steps:{opened:4},exits:{line:{pairing:1}}},mac:{steps:{opened:2}}})');
  const row = window.document.querySelector('[data-milestone="opened"]');
  expect([...row.cells].map(cell => cell.textContent).slice(1)).toEqual(["4", "2", "—", "—", "—"]);
  expect(window.document.querySelector('[data-milestone="line"] td').title).toContain("1");
});

it("consumes the one-off setup target when the dialog opens", () => {
  const { w, a } = boot();
  a.forgetConnectTarget = vi.fn();
  const dialog = w.document.createElement("dialog");
  const sheet = w.document.createElement("div");
  a.connectAccount.attach(dialog, sheet);
  dialog.open = true;
  dialog.dispatchEvent(new w.Event("toggle"));
  expect(a.forgetConnectTarget).toHaveBeenCalled();
});

it("keeps the first successful answer separate from later dialogs, then stops", () => {
  const { f, answer, sent } = boot();
  f.step("opened");
  answer("ok");
  expect(sent().map(e => e.step)).toEqual(["opened"]);
  f.step("setup_done");
  f.step("download");
  f.step("opened");
  f.close();
  answer("ok");
  f.step("download");
  answer("ok");
  expect(sent().map(e => e.step)).toEqual(["opened", "setup_done", "opened", "opened", "first_answer"]);
});

it("counts two complete runs and ignores later updates", () => {
  const { f, answer, sent } = boot();
  for (let i = 0; i < 2; i++) {
    f.step("opened");
    f.step("setup_done");
    answer("ok");
    f.step("download");
  }
  expect(sent().map(e => e.step)).toEqual(Array(2).fill(["opened", "setup_done", "first_answer"]).flat());
});

it("reports the furthest step only once on pagehide, except for the back-forward cache", () => {
  const { w, f, sent } = boot();
  f.step("opened");
  f.step("line");
  f.step("plan_chosen");
  w.dispatchEvent(new w.PageTransitionEvent("pagehide", { persisted: true }));
  expect(sent().filter(e => e.error)).toEqual([]);
  w.dispatchEvent(new w.PageTransitionEvent("pagehide"));
  f.close();
  expect(sent().filter(e => e.error)).toEqual([{ system: "windows", step: "line", error: "unknown" }]);
  expect(f.count("app_connect_exit", { system: "mac", step: "setup_done", error: "pairing" })).toBe(false);
});

it.each(["expired", "consumed", "reopened"])("settles a deferred download once when %s", action => {
  const { w, f, sent } = boot();
  const clock = vi.spyOn(w.Date, "now").mockReturnValue(100);
  const timers = [];
  vi.spyOn(w, "setTimeout").mockImplementation(fn => timers.push(fn));
  f.step("opened");
  f.step("plan_chosen");
  f.step("download");
  f.defer(200);
  f.close();
  f.close();
  expect(sent().filter(event => event.error)).toEqual([]);
  if (action === "consumed") f.handOff();
  if (action === "reopened") f.step("opened");
  clock.mockReturnValue(201);
  for (const timer of timers) timer();
  expect(sent().filter(event => event.error)).toEqual(action === "expired" ?
    [{ system: "windows", step: "download", error: "unknown" }] : []);
  clock.mockRestore();
});
