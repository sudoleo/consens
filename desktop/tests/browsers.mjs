/**
 * The way from consens to the app and back, in the real browsers of a hosted Mac. What they allow a
 * web page depends on where it comes from, so this one is a public https page with our script in it.
 * A page on 127.0.0.1 may do more and proves nothing.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

import { Arrival } from "../../connect/arrival.mjs";
import { sleep, until } from "../../tests/connect/helpers.mjs";
import { HERE } from "./measure.mjs";

if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("Only on a hosted Mac: this opens the browsers of whoever sits here.");
const SITE = "https://example.com";
const CODE = "ABCDE-23456", NUMBER = "1234 5678", MAIL = "person@example.invalid";
const pictures = path.join(HERE, "../target/pictures");
fs.mkdirSync(pictures, { recursive: true });
const source = ["connect-desktop.js", "desktop-pairing.js"].map(name => fs.readFileSync(path.join(HERE, "../../static/js", name), "utf8")).join("\n");

/** The hand-over as the page does it, with the person's yes given and the server's answers made up. */
const handOver = ({ port, state }) => `
  const sum = async text => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");
  window.auth = { currentUser: { uid: "u", email: ${JSON.stringify(MAIL)} } };
  window.App = { connectKey: { sum }, planAccess: { uid: "u" }, connect: { subscribe() {}, allowed: () => ["claude"], request: async () => ({ status: "waiting" }) },
    connectSetup: { newPairing: async () => ({ pairing_id: "p", code: ${JSON.stringify(CODE)}, number: ${JSON.stringify(NUMBER)} }), cancelCode() {}, takeDownload() {}, returnIssue() {}, expiredReturn() {},
      handOver: run => run(() => true, () => {}) } };
  ${source}
  App.desktopPairing.run({ call: { port: ${port}, state: ${JSON.stringify(state)} }, current: () => true, keep() {} });`;

/** One browser over WebDriver, which all three speak. */
async function browser(name, command, args, port, capabilities) {
  const driver = spawn(command, args, { stdio: "ignore" });
  const failed = new Promise((_, reject) => driver.once("error", reject));
  const call = async (method, where, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${where}`, { method, body: body && JSON.stringify(body), headers: { "content-type": "application/json" } });
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${name} ${where}: ${JSON.stringify(value).slice(0, 300)}`);
    return value;
  };
  let session;
  for (let left = 8; !session; left--) {
    await Promise.race([sleep(2000), failed]);
    session = await call("POST", "/session", { capabilities: { alwaysMatch: capabilities } }).catch(error => { if (!left) throw error; });
  }
  const at = "/session/" + session.sessionId;
  return {
    version: session.capabilities.browserVersion,
    open: url => call("POST", at + "/url", { url }),
    url: () => call("GET", at + "/url"),
    back: () => call("POST", at + "/back", {}),
    run: script => call("POST", at + "/execute/sync", { script, args: [] }),
    async close() { await call("DELETE", at).catch(() => {}); driver.kill(); },
  };
}
const shot = name => execFileSync("/usr/sbin/screencapture", ["-x", path.join(pictures, name + ".png")]);

async function rehearse(name, page) {
  try {
    const arrival = new Arrival({ base: SITE });
    await arrival.start();
    const port = arrival.server.address().port, heard = [];
    arrival.server.on("request", request => heard.push({ method: request.method, referer: request.headers.referer, path: request.url.split("?")[0] }));
    const settledAt = reason => `${SITE}/app?connect=done&state=${arrival.state}${reason}`;
    const go = async expected => {
      await page.open(SITE + "/");
      assert.equal(await page.run("return location.origin"), SITE);
      const began = Date.now();
      await page.run(handOver({ port, state: arrival.state }));
      await until(async () => { await sleep(150); return await page.url() === expected; }, 15_000).catch(async () => { shot("browser-" + name + "-stuck"); assert.fail(`${name}: ${await page.url()} instead of ${expected}, the app heard ${JSON.stringify(heard)}`); });
      return Date.now() - began;
    };
    const time = await go(settledAt(""));
    assert.equal(await arrival.code, CODE);
    assert(arrival.matches(CODE, MAIL, NUMBER) && !arrival.matches(CODE, "other@example.invalid", NUMBER));
    assert.deepEqual(heard.filter(one => one.path !== "/favicon.ico"), [{ method: "GET", referer: undefined, path: "/pair" }]);
    shot("browser-" + name);
    // Back must not hand the code in again, nor land on a page that holds it.
    await page.back();
    await sleep(1500);
    assert.equal(await page.url(), SITE + "/");
    assert.equal(heard.filter(one => one.path === "/pair").length, 1);
    await page.run("localStorage.clear()");
    await go(settledAt("&reason=used"));
    arrival.close();
    await page.open(SITE + "/");
    await page.run("localStorage.clear()");
    await page.run(handOver({ port, state: arrival.state }));
    await sleep(3000);
    shot("browser-" + name + "-app-gone");
    await page.back();
    await until(async () => { await sleep(300); return await page.url() === SITE + "/" && await page.run("return document.title") === "Example Domain"; }, 15_000);
    console.log(`ok   ${name} ${page.version}: there and back in ${time} ms, used once, and Back leads to consens when the app has gone`);
  } finally { await page.close(); }
}

const engines = [
  ["safari", "/usr/bin/safaridriver", ["-p", "4555"], 4555, { browserName: "safari" }],
  ["chrome", "chromedriver", ["--port=4556"], 4556, { browserName: "chrome" }],
  ["firefox", "geckodriver", ["--port", "4557"], 4557, { browserName: "firefox" }],
];
const failures = [];
for (const engine of engines) await browser(...engine).then(page => rehearse(engine[0], page)).catch(error => { failures.push(engine[0]); console.log("FAIL " + engine[0], error); });
assert.deepEqual(failures, []);
process.exit(0);
