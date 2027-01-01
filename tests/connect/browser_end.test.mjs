/** How the browser of the AI is shared and ends (connect/browser.mjs, looks.mjs), alone and with a whole program around it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { groundNow } from "../../connect/gate.mjs";
import { Browser, memoryOf } from "../../connect/browser.mjs";
import { Page } from "../../connect/page.mjs";
import { lives, strays } from "../../connect/process.mjs";
import { html, open, real } from "./browser_open.mjs";
import { computer, frames, newChat, question, tempDir, until } from "./helpers.mjs";

test("a browser that dies in the middle of a step ends the call, leaves nothing, and the next one is new", real, async (t) => {
  const { act, browser, page, tmp, place } = await open(t);
  const one = browser.running;
  const { profile } = one;
  // strays() has no Windows implementation. Chromium knows its own
  // helpers before the crash, so their PIDs can still be checked afterwards.
  const { processInfo } = await one.send("SystemInfo.getProcessInfo");
  const pids = processInfo.map(({ id }) => id).filter((id) => id > 0);
  assert.ok(pids.includes(one.child.pid));
  if (process.platform !== "win32") assert.ok((await strays({ tmp: profile })).length > 0, "its processes are known by its folder");
  const going = act({ do: "wait", seconds: 5 });
  process.kill(one.child.pid, "SIGKILL");
  await assert.rejects(going, { told: true, code: "gone" });
  await one.gone;
  assert.equal(page.now, null);
  assert.equal(fs.existsSync(profile), false);
  await until(() => !pids.some(lives));
  // Chromium may have spawned another helper after getProcessInfo.
  if (process.platform !== "win32") await until(async () => !(await strays({ tmp: profile })).length);
  const next = new Page({ projects: () => [place.project], address: async () => place.project, outside: async () => "" });
  await next.open(browser);
  assert.deepEqual(await next.act([{ do: "open" }]), { done: 1, error: "" });
  await next.close();
  assert.equal(browser.running, null, "it ends with the last page");
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test("one browser is enough for several chats, which share nothing, and memory ends it", real, async (t) => {
  const mb = 1024 * 1024;
  let held = [100 * mb];
  const pages = { "/": html(`<script>document.title = localStorage.seen || "new"; localStorage.seen = "seen";</script>`) };
  const { act, look, browser, place } = await open(t, pages, { browser: { memory: async () => held, every: 60_000 } });
  const [other, third] = [0, 1].map(() => new Page({ projects: () => [place.project], address: async () => place.project, outside: async () => "" }));
  await Promise.all([other.open(browser), third.open(browser)]);
  assert.equal(other.browser, browser.running);
  await act({ do: "open" });
  await other.act([{ do: "open" }]);
  assert.deepEqual([(await look()).title, (await other.look()).title], ["seen", "new"]);
  await third.close();
  assert.ok(browser.running, "it stays for the others");
  await browser.look(browser.running);
  assert.ok(browser.running);
  held = [100 * mb, 2000 * mb];
  await browser.look(browser.running);
  await until(() => !browser.running);
  assert.equal(other.ended, "memory");
  await other.close();
});

test("what the browser holds is measured by its processes", real, async (t) => {
  const { browser } = await open(t);
  await browser.look(browser.running);
  assert.ok(browser.running.held > 50 * 1024 * 1024);
  assert.equal((await memoryOf([process.pid])).length, 1);
  t.diagnostic(`${Math.round(browser.running.held / 1024 / 1024)} MB resident in all of its processes, shared memory counted in each`);
});

test("it ends by itself when this program is killed", { ...real, skip: real.skip || process.platform === "win32" }, async (t) => {
  const tmp = tempDir(t);
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { Browser } from ${JSON.stringify(new URL("../../connect/browser.mjs", import.meta.url).href)};
    const browser = new Browser({ tmp: () => ${JSON.stringify(tmp)}, room: async () => true });
    await browser.context({ proxy: "127.0.0.1:9", attached() {} });
    console.log(browser.running.child.pid);
    setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
  const pid = Number(await new Promise((resolve) => { child.stdout.once("data", (data) => resolve(String(data))); }));
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && lives(pid));
  const killed = once(child, "exit");
  child.kill("SIGKILL");
  assert.deepEqual(await killed, [null, "SIGKILL"]);
  // Chromium only sees the pipe close once the parent exits. A new ps process per poll
  // competes with the very browser we are waiting for on busy test hosts.
  await until(() => !lives(pid));
  await until(async () => !(await strays({ tmp })).length);
});

const SHOP = `require("node:http").createServer((q, r) => r.writeHead(200, { "content-type": "text/html" }).end('<title>Shop</title><button onclick="this.textContent = \\'Bought\\'">Buy</button>')).listen(0, "127.0.0.1");`;

/** A whole program with a chat whose project is up. */
async function shop(t, options = {}) {
  const setup = await computer(t, { hosts: { browser: { room: async () => true } }, ...options });
  const { app, server } = setup;
  app.runs.commands = () => "contained";
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, "hello"));
  const { folder } = app.store.get(chat);
  fs.writeFileSync(path.join(folder, "shop.cjs"), SHOP);
  const { place } = app.runs.groundOf(chat);
  const { id } = app.running.start({ ...groundNow({ chat, place, folder }), command: `${JSON.stringify(process.execPath)} shop.cjs`, title: "Shop" });
  // The periodic check can happen even before the first port lookup finishes.
  app.hosting.enforce();
  // On Windows a single process lookup can take 20 s before the port
  // check even begins. Use the project's normal readiness deadline.
  const { state, code, exit } = await app.running.ready(id);
  assert.equal(state, "up", `${code} ${exit ?? ""}\n${app.running.entries.get(id).log}`);
  return { ...setup, chat, project: id };
}
const profiles = ({ tmp }) => (fs.existsSync(tmp) ? fs.readdirSync(tmp, { recursive: true }).filter((name) => /(^|[\\/])b-[^\\/]+$/.test(name)) : []);
async function nothingLeft({ looks: { browser } }, paths) {
  await until(() => !browser.running, 8000);
  await Promise.all(browser.ending);
  assert.deepEqual(profiles(paths), []);
}

for (const model_id of ["plan:claude:opus", "plan:chatgpt:gpt-test"]) {
  test(`an answer of ${model_id} uses the page of its project, and the page ends once nobody needs it`, real, async (t) => {
    const { app, server, chat, paths } = await shop(t, { hosts: { browser: { room: async () => true }, looks: { idle: 500 } } });
    const steps = [["look_at_page", {}], ["act_on_page", { steps: [{ do: "click", x: 30, y: 20 }] }]];
    const result = await server.ask("POST", "/agent", question(chat, `use ${JSON.stringify(steps)}`, { model_id }));
    const last = result.frames.at(-1);
    assert.equal(last.type, "final");
    const { turns } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
    const turn = turns.at(-1);
    assert.match(turn.assistant_response, /button "Buy" \[e1\][\s\S]*button "Bought"/);
    const lines = turn.agent_activity.filter(({ name }) => name === "browser");
    assert.deepEqual(lines.map(({ status, action, title }) => [status, action, title]), [["succeeded", "look", "Shop"], ["succeeded", "click", "Shop"]]);
    for (const { view } of lines) assert.deepEqual([...app.store.bytes(chat, view.id).subarray(0, 2)], [0xff, 0xd8]);
    await nothingLeft(app, paths);
    assert.equal(app.running.of(chat)[0].state, "up", "the project goes on");
  });
}

/** An answer that has its page open and waits. */
async function waiting(t) {
  const setup = await shop(t);
  const { app, server, chat } = setup;
  const waits = `use ${JSON.stringify([["act_on_page", { steps: [{ do: "open" }, { do: "wait", seconds: 10 }] }]])}`;
  const body = question(chat, waits);
  const answer = server.request("POST", "/agent", body);
  await until(() => frames(answer.text()).some(({ type, data }) => type === "activity" && data.name === "browser"));
  await until(() => app.runs.of(chat)[0]?.seat?.screen.page?.now, 15_000);
  return { ...setup, request: body.client_request_id };
}

test("Stop in the middle of a step leaves the page for the next answer, and a chat that is deleted takes it along", real, async (t) => {
  const { app, server, chat, paths, request } = await waiting(t);
  app.runs.stop(chat, request);
  await until(() => !app.runs.of(chat).length);
  assert.ok(app.looks.screens.get(chat).page.now);
  const { turns } = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json;
  assert.equal(turns.at(-1).agent_activity.find(({ name }) => name === "browser").status, "cancelled");
  await app.api.deleteChat(chat);
  await nothingLeft(app, paths);
  assert.equal(app.looks.screens.size, 0);
});

test("the end of the program leaves no browser", real, async (t) => {
  const { app, paths } = await waiting(t);
  await app.stop();
  assert.equal(app.looks.browser.running, null);
  assert.ok(!fs.existsSync(paths.tmp) || !profiles(paths).length);
});
