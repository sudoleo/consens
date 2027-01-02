import { expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const check = (id, state, key, repair, values) => ({ id, state, key: "doctor." + key, repair, values });
const key = "a".repeat(32);
const ok = check("browser", "ok", "approved");
const waiting = check("browser", "warn", "waiting", "approve");
const reload = check("claude.models", "fail", "models_empty", "claude.models");
const listed = check("claude.models", "ok", "models", "", { count: 2 });
const pause = () => new Promise(resolve => setImmediate(resolve));

async function page({ rows = [ok], raw = {}, ask, unavailable, id = "mac", device = true, offline = false } = {}) {
  const computer = { id, name: "Laptop", platform: "mac", online: true, providers: {}, version: "1.2.3", ...raw };
  const request = vi.fn(async () => ({ devices: device ? [computer] : [] }));
  const connect = {
    devices: () => [computer], user: () => "owner", subscribe: vi.fn(), allowed: () => ["claude", "chatgpt", "gemini"],
    systemOf: name => name, app: () => raw.download || "", request, firstReady: vi.fn(),
    PROVIDERS: { claude: { name: "Claude", program: "Claude Code" }, chatgpt: { name: "ChatGPT" }, gemini: { name: "Gemini" } },
    ask: vi.fn(ask || (async () => { if (unavailable) throw unavailable; return { checks: rows }; })),
  };
  const { window, document } = loadScripts(["static/js/modal-dialog.js", "static/js/connect-details.js", "static/js/connect-doctor.js"], { before(win) {
    if (offline) Object.defineProperty(win.navigator, "onLine", { value: false });
    win.App = {
      connect, connectKey: { of: vi.fn(async () => ({ id: key })) },
      connectAccess: { of: () => ({ status: "ready", key: { state: "allowed" } }), line: (device, action) => "connect " + action,
        ready: vi.fn(async () => true), unproven: () => "" },
      connectSetup: { open: vi.fn(), update: vi.fn(), confirmSwitch: vi.fn(async () => true) }, connectApprove: { open: vi.fn(async () => true) },
      agentChat: { choosePlan: vi.fn() }, confirm: vi.fn(async () => true), copyText: vi.fn(),
    };
  } });
  const { App } = window;
  App.connectDoctor.open({ device: id });
  await pause();
  const find = selector => document.querySelector(selector);
  return { document, App, find, connect, press: name => find('[data-check="' + name + '"] button').click() };
}

it("only reads the selected computer and hides the full list if all checks pass", async () => {
  const { App, connect, find } = await page({ rows: [ok, listed] });
  expect(connect.request.mock.calls).toEqual([["GET", "/agent/connect?diagnosis=1"]]);
  expect(connect.ask.mock.calls).toEqual([["mac", "GET", "/doctor?key=" + key]]);
  expect(App.connectKey.of).toHaveBeenCalledWith("owner", { existing: true });
  expect(find(".doctor-good").textContent).toContain("Everything looks good");
  expect(find(".doctor-more").open).toBe(false);
  expect(find("pre")).toBeNull();
});

it("shows only a preview of fixed fields and copies exactly that text only on a click", async () => {
  const secret = "cns_dev_abc anna@example.org /Users/Anna/Client My Chat C:\\Users\\Anna";
  const { App, connect, find } = await page({ raw: { name: secret, version: secret, platform: secret }, rows: [
    { ...reload, values: { path: secret, token: secret, account: secret, title: secret }, error: secret },
    { ...reload, key: secret }, { ...reload, id: "claude.models.." + secret }, { ...reload, state: secret },
  ] });
  const preview = find("pre");
  expect(preview.textContent).toContain("claude.models fail doctor.models_empty");
  expect(preview.textContent).not.toMatch(/cns_dev|@|Users|Client|Anna|Chat/);
  expect(preview.closest("details").open).toBe(false);
  preview.closest("details").querySelector("summary").click();
  expect(App.copyText).not.toHaveBeenCalled();
  preview.nextSibling.click();
  expect(App.copyText).toHaveBeenCalledWith(preview.textContent, preview.nextSibling);
  expect(connect.ask).toHaveBeenCalledTimes(1);
  expect(connect.request).toHaveBeenCalledTimes(1);
  const itText = find("p.doctor-preview");
  itText.nextSibling.click();
  expect(App.copyText).toHaveBeenLastCalledWith(itText.textContent, itText.nextSibling);
  expect(itText.textContent).toContain("/connect/ws");
});

it.each(["mac", "windows"])("explains how to start on %s and keeps doctor as the last resort", async platform => {
  const { connect, find, document } = await page({ raw: { online: false, platform, providers: { claude: { host: "desktop" } }, download: "/app", last_seen_at: "2026-02-01T10:00:00Z" } });
  expect(connect.ask).not.toHaveBeenCalled();
  expect(find("ol").children.length).toBe(3);
  expect(find("ol").textContent).toContain(platform === "mac" ? "Command" : "Windows key");
  expect(find(".doctor-content").textContent).toMatch(/Approved at last check.*Last seen.*1\.2\.3/);
  const codes = [...document.querySelectorAll("code")];
  expect(codes.map(node => node.textContent)).toEqual(["connect repair", "connect run", "connect doctor"]);
  expect(codes.at(-1).closest("details details").open).toBe(false);
});

it("separates the access question from sleep and an offline browser from an offline computer", async () => {
  const waiting = await page({ raw: { online: false, awaiting: "access" } });
  expect(waiting.find(".doctor-content").textContent).toContain("Answer the access question");
  expect(waiting.find("code")).toBeNull();
  const own = await page({ offline: true });
  expect(own.find(".doctor-content").textContent).toContain("This device is offline");
  expect(own.connect.request).not.toHaveBeenCalled();
  expect(own.connect.ask).not.toHaveBeenCalled();
});

it("offers an update for an older computer and a new pairing for a missing one", async () => {
  const old = await page({ unavailable: { status: 404 }, raw: { available_version: "1.2.4", providers: { claude: { state: "ready", models: [{ id: "one" }] } } } });
  expect(old.find(".doctor-content").textContent).toContain("One model available");
  old.press("version");
  expect(old.App.connectSetup.update).toHaveBeenCalledWith("mac");
  const gone = await page({ device: false });
  gone.press("computer");
  expect(gone.App.connectSetup.open).toHaveBeenCalledWith({ another: true, terminal: true });
});

it("uses the approval dialog and rechecks just that key", async () => {
  const { App, connect, press, find } = await page({ ask: async (_, method, path) => ({ checks: [path.includes("&id=browser") ? ok : waiting] }) });
  press("browser");
  await pause();
  expect(App.connectApprove.open).toHaveBeenCalledWith("mac");
  expect(connect.ask).toHaveBeenLastCalledWith("mac", "GET", "/doctor?key=" + key + "&id=browser");
  expect(find(".doctor-good")).toBeTruthy();
});

it("signs a repair once and checks the whole provider afterwards", async () => {
  const result = Promise.withResolvers();
  const { connect, press, find } = await page({ ask: async (_, method, path) => method === "GET" ? { checks: path.includes("id=claude") ? [listed] : [reload, ok] } : result.promise });
  press("claude.models");
  press("claude.models");
  await pause();
  expect(connect.ask).toHaveBeenLastCalledWith("mac", "POST", "/doctor/repair", { id: "claude.models" }, { sign: true });
  result.resolve(listed);
  await pause();
  expect(connect.ask).toHaveBeenCalledTimes(3);
  expect(find(".doctor-more").textContent).toMatch(/Approved.*2 models available/);
  expect(find(".doctor-good")).toBeTruthy();
});

it("doesn’t submit a repair after a declined approval or a cancelled account change", async () => {
  const { App, connect, press } = await page({ rows: [reload, check("chatgpt.login", "fail", "plan_permission", "chatgpt.switch")] });
  App.connectAccess.ready.mockResolvedValue(false);
  press("claude.models");
  await pause();
  App.connectSetup.confirmSwitch.mockResolvedValue(false);
  press("chatgpt.login");
  await pause();
  expect(App.connectSetup.confirmSwitch).toHaveBeenCalledWith("Laptop");
  expect(connect.ask).toHaveBeenCalledTimes(1);
});

it("names the reset time and selects the other available plan without sending", async () => {
  const { App, connect, press, find } = await page({ rows: [listed, check("chatgpt.limit", "warn", "limit", "chatgpt.another", { until: "2027-01-02T09:00:00Z" })] });
  expect(find(".doctor-content").textContent).toContain("Used up until");
  const other = { plan: "claude", device_id: "mac" };
  connect.firstReady.mockReturnValue(other);
  press("chatgpt.limit");
  expect(App.agentChat.choosePlan).toHaveBeenCalledWith(other);
  expect(connect.ask).toHaveBeenCalledTimes(1);
});

it("guides the person to the Mac setting, and checks startup only", async () => {
  const { press, connect, find } = await page({ rows: [check("service", "warn", "no_auto", "settings")] });
  press("service");
  expect(find(".doctor-guide").textContent).toContain("Login Items");
  find(".doctor-guide button").click();
  await pause();
  expect(connect.ask).toHaveBeenLastCalledWith("mac", "GET", "/doctor?id=service");
});

it("lets only the current account and current computer finish a check", async () => {
  const old = Promise.withResolvers();
  const { App, connect, find } = await page({ ask: () => old.promise });
  App.connectDoctor.open({ device: "removed" });
  await pause();
  old.resolve({ checks: [reload] });
  await pause();
  expect(find('[data-check="claude.models"]')).toBeNull();
  connect.subscribe.mock.calls[0][0]({ account: true });
  expect(find("dialog").open).toBe(false);
  expect(find(".doctor-content").textContent).toBe("");
});

it("offers installation without asking a signed-in ChatGPT user to change account", async () => {
  const { find } = await page({ rows: [check("chatgpt.program", "warn", "missing", "chatgpt.install"), check("chatgpt.login", "ok", "signed_in", "chatgpt.switch")] });
  expect(find('[data-check="chatgpt.program"] button').textContent).toBe("Install");
  expect(find('[data-check="chatgpt.program"] p').textContent).toContain("150 MB");
});

it("keeps a deferred service repair visible as a warning without reporting failure or success", async () => {
  const { find, press } = await page({ ask: async (_, method) => method === "POST"
    ? check("service", "warn", "busy", "service") : { checks: [check("service", "warn", "not_running", "service")] } });
  press("service");
  await pause();
  expect(find('[data-check="service"]').dataset.tone).toBe("warn");
  expect(find('[data-check="service"] p').textContent).toContain("Wait for all replies");
  expect(find("dialog").textContent).not.toMatch(/Everything looks good|repair failed/);
});

it("explains running ChatGPT work and prevents a switch until the next check", async () => {
  const { find } = await page({ raw: { installs: 3, providers: { chatgpt: { busy: true } } },
    rows: [check("chatgpt.login", "ok", "signed_in", "chatgpt.switch")] });
  expect(find('[data-check="chatgpt.login"]').textContent).toContain("Wait for the current work");
  expect(find('[data-check="chatgpt.login"] button').disabled).toBe(true);
});

it("shows the fallback for a blocked Windows service and explains why a busy repair stopped", async () => {
  const service = check("service", "warn", "scheduler", "service");
  const { find, press } = await page({ raw: { platform: "windows" }, ask: async (_, method) => {
    if (method === "POST") throw Object.assign(new Error("secret"), { code: "busy" });
    return { checks: [service] };
  } });
  expect(find(".doctor-content").textContent).toContain("PowerShell");
  press("service");
  await pause();
  expect(find(".doctor-notice").textContent).toContain("Nothing was interrupted");
  expect(find("dialog").textContent).not.toContain("secret");
});

it("leaves a manual account change on the computer and asks only for the updated plan", async () => {
  const { connect, press, find } = await page({ rows: [check("claude.login", "warn", "signed_out", "claude.login")] });
  press("claude.login");
  expect(find(".doctor-guide").textContent).toContain("/login");
  expect(connect.ask).toHaveBeenCalledTimes(1);
  connect.ask.mockResolvedValueOnce(check("claude.login", "ok", "signed_in", "claude.switch"));
  connect.ask.mockResolvedValueOnce({ checks: [check("claude.login", "ok", "signed_in", "claude.switch")] });
  find(".doctor-guide button").click();
  await pause();
  expect(connect.ask.mock.calls.slice(1)).toEqual([
    ["mac", "POST", "/doctor/repair", { id: "claude.refresh" }, { sign: true }],
    ["mac", "GET", "/doctor?id=claude"],
  ]);
  expect(find(".doctor-good")).toBeTruthy();
});

it("uses the setup messages for all provider details without exposing the executable", async () => {
  const { App } = await page();
  const rows = Object.keys(App.connectDetails).map(key => check("claude.login", "warn", key));
  const { find } = await page({ rows, raw: { providers: { claude: { path: "/Users/Private/claude" } } } });
  for (const text of Object.values(App.connectDetails)) expect(find(".doctor-content").textContent).toContain(text);
  expect(find("pre").textContent).not.toContain("/Users/Private");
});

it("replaces every provider row after a reload and never loses a new login error", async () => {
  const stale = check("chatgpt.models", "fail", "models_unavailable", "chatgpt.models");
  const signed = check("chatgpt.login", "ok", "signed_in");
  const expired = check("chatgpt.login", "fail", "login_expired", "chatgpt.login");
  const unknown = check("chatgpt.models", "info", "unknown");
  const { press, find } = await page({ ask: async (_, method, path) => method === "POST" ? unknown :
    { checks: path.includes("id=chatgpt") ? [expired, unknown] : [signed, stale] } });
  press("chatgpt.models");
  await pause();
  expect(find(".doctor-good")).toBeNull();
  expect(find('[data-check="chatgpt.login"]').dataset.tone).toBe("fail");
});

it("goes offline during repair, keeps the report current and shows commands for the installed version", async () => {
  const { press, find } = await page({ ask: async (_, method) => {
    if (method === "POST") throw { code: "device_offline" };
    return { checks: [reload] };
  } });
  press("claude.models");
  await pause();
  expect(find("pre").textContent).toContain("offline");
  expect(find(".doctor-content").textContent).not.toContain("connect repair");
  expect(find("code").textContent).toBe("connect run");
});

it("uses the available terminal commands and only offers real updates", async () => {
  const { find } = await page({ raw: { online: false, version: "1.17.17" } });
  expect(find(".doctor-content").textContent).not.toMatch(/consens icon|connect repair/);
  expect(find("code").closest("details")?.open).not.toBe(false);
  for (const available_version of ["", "1.17.17", "1.17.9"]) {
    const old = await page({ unavailable: { status: 404 }, raw: { version: "1.17.17", available_version } });
    expect(old.find('[data-check="version"] button')).toBeNull();
  }
});

it("lets setup take over an alternative and explains Gemini's own updates", async () => {
  const { App, connect, press, find } = await page({ rows: [listed,
    check("gemini.version", "fail", "update_manual", "gemini.manual"),
    check("chatgpt.limit", "warn", "limit", "chatgpt.another")] });
  expect(find('[data-check="gemini.version"]').textContent).not.toContain("Claude");
  App.connectSetup.usePlan = vi.fn(() => true);
  connect.firstReady.mockReturnValue({ plan: "claude" });
  press("chatgpt.limit");
  expect(App.connectSetup.usePlan).toHaveBeenCalledWith("claude");
  expect(App.agentChat.choosePlan).not.toHaveBeenCalled();
});

it("signs the Claude update shown in the diagnostic row", async () => {
  const target = "a".repeat(32);
  const row = { ...check("claude.version", "fail", "update_required", "claude.update"), target };
  const { connect, press, find } = await page({ rows: [row, ok] });
  expect(find("pre").textContent).not.toContain(target);
  press("claude.version");
  await pause();
  expect(connect.ask).toHaveBeenCalledWith("mac", "POST", "/doctor/repair", { id: "claude.update", target }, { sign: true });
});

it("asks again with the current Claude target after a signed repair conflicts", async () => {
  let target = "a".repeat(32);
  const posts = [];
  const { press, document } = await page({ ask: async (_, method, path, body) => {
    if (method === "POST") {
      posts.push(body);
      target = "b".repeat(32);
      throw Object.assign(new Error(), { status: 409, code: "program_changed" });
    }
    return { checks: [{ ...check("claude.version", "fail", "update_required", "claude.update"), target }, ok] };
  } });
  press("claude.version");
  await pause();
  expect(document.body.textContent).toContain("The installation has changed. Check again before continuing.");
  expect(posts).toEqual([{ id: "claude.update", target: "a".repeat(32) }]);
  press("claude.version");
  await pause();
  expect(posts[1]).toEqual({ id: "claude.update", target: "b".repeat(32) });
});
