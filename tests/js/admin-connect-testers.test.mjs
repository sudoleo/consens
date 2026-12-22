/**
 * The admin page's switch for the test group of the own AI plans: it saves at
 * once, never touches the plan, and goes back when the server refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { ROOT } from "./helpers/appWindow.mjs";

const SOURCE = readFileSync(path.join(ROOT, "static/js/admin.js"), "utf8");
const SECTION = SOURCE.slice(SOURCE.indexOf("// === Account tier (Free / Plus / Pro) ==="), SOURCE.indexOf("// === Consensus API keys ==="));

function boot(refusal) {
  const { window } = new JSDOM(readFileSync(path.join(ROOT, "templates/admin.html"), "utf8"), { runScripts: "outside-only" });
  const account = { uid: "u1", email: "tester@example.test", tier: "free", connect_tester: false };
  const calls = [];
  window.shareAdminRequest = async (method, url, body) => {
    calls.push([method, url, body]);
    if (method === "PUT") {
      if (refusal) throw new Error(refusal);
      account.connect_tester = body.tester;
    }
    if (url === "/api/admin/account-tiers") {
      return { accounts: [], testers: account.connect_tester ? [account] : [],
        changes: [{ uid: "u1", email: account.email, from_tier: "free", to_tier: "free", connect_tester: account.connect_tester },
          { uid: "u2", from_tier: "free", to_tier: "plus", connect_tester: null }] };
    }
    return { account: { ...account } };
  };
  window.eval(`const chip = (kind, text) => { const el = document.createElement("span"); el.textContent = text; return el; };
    const formatAdminDay = String, formatAdminTime = String, renderOverview = () => {}, activateTab = () => {};
    ${SECTION}; window.openAccount = openAccount;`);
  const $ = (id) => window.document.getElementById(id);
  const settled = () => new Promise((done) => { setTimeout(done, 10); });
  const toggle = async () => { $("accountConnectTester").click(); await settled(); };
  return { window, calls, $, settled, toggle };
}

describe("test group for own AI plans", () => {
  it("lets one account in and out again without touching its plan", async () => {
    const { window, calls, $, settled, toggle } = boot();
    window.openAccount("tester@example.test");
    await settled();
    expect($("accountConnectTester").checked).toBe(false);
    await toggle();
    expect(calls.filter(([method]) => method === "PUT")).toEqual([["PUT", "/api/admin/connect-tester", { identifier: "u1", tester: true, note: "" }]]);
    expect($("accountConnectTester").checked).toBe(true);
    expect($("accountTierStatus").textContent).toBe("tester@example.test is now in the test group.");
    expect($("connectTestersContainer").textContent).toContain("tester@example.test");
    expect($("accountTiersContainer").textContent).toBe("Everyone is on Free.");
    expect($("accountTierChangesContainer").textContent).toContain("test group for own AI plans, added");
    expect($("accountTierChangesContainer").textContent).toContain("u2: Free → Plus");
    await toggle();
    expect(calls.filter(([method]) => method === "PUT").at(-1)[2].tester).toBe(false);
    expect($("connectTestersContainer").textContent).toBe("Nobody yet.");
  });

  it("shows what is true when the server refuses", async () => {
    const { window, $, settled, toggle } = boot("This account is being deleted.");
    window.openAccount("u1");
    await settled();
    await toggle();
    expect($("accountConnectTester").checked).toBe(false);
    expect($("accountConnectTester").disabled).toBe(false);
    expect($("accountTierStatus").textContent).toBe("This account is being deleted.");
  });
});
