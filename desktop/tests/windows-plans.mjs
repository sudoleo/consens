import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { locate, privateDir } from "../../connect/paths.mjs";
import { childEnv } from "../../connect/policy.mjs";
import { killTree, run, system } from "../../connect/process.mjs";
import { CODEX } from "../../connect/programs.mjs";
import { Providers } from "../../connect/providers/index.mjs";
import { OPENAI } from "../../connect/providers/siwc.mjs";
import { realDrivers } from "../../connect/work.mjs";

const [sid, arch] = process.argv.slice(2);
assert.equal(process.platform, "win32");
assert.equal(process.arch, arch.toLowerCase());
const identities = (kind) => execFileSync(system("whoami"), [kind, "/fo", "csv", "/nh"], { encoding: "utf8" }).match(/S-1-[\d-]+/g) || [];
assert.deepEqual(identities("/user"), [sid], "expected the disposable user");
const groups = identities("/groups");
assert.ok(groups.includes("S-1-5-32-545") && !groups.includes("S-1-5-32-544"), "must belong to Users and not Administrators");
const home = os.homedir();
assert.match(path.basename(home), /^consens[a-f0-9]{10}$/i);
assert.equal(path.relative(home, process.env.LOCALAPPDATA).toLowerCase(), "appdata\\local");
assert.ok(!process.env.GITHUB_ACTIONS, "runner environment inherited");
console.log(`Standard Windows user on ${process.arch} (build ${os.release()})`);

const paths = locate();
privateDir(paths.home);
process.chdir(paths.home);
const drivers = realDrivers({ paths });
const providers = new Providers({ paths, drivers });
providers.allowed = Object.keys(drivers);

// Only a handoff, never a user action. Neither the URL nor CLI output belongs in CI logs.
function loginPage(command, args, expected, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: childEnv(), cwd: paths.home, ...options, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => finish("timed out"), 60_000);
    let done = false;
    function finish(reason) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child.exitCode === null) killTree(child.pid, "SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      if (reason) reject(new Error(`sign-in URL missing (${reason})`));
      else resolve();
    }
    for (const stream of [child.stdout, child.stderr]) {
      let tail = "";
      stream.on("data", chunk => {
        tail = (tail + chunk).slice(-16_384);
        if (expected.test(tail)) finish();
      });
    }
    child.once("error", err => finish(err.code));
    child.once("close", code => finish(`exit ${code}`));
  });
}

async function install(id) {
  const driver = drivers[id];
  await providers.refresh(id);
  assert.equal(providers.states[id].state, "absent", "program already present before setup");
  await driver.installer.serve(providers);
  const { state, detail } = providers.states[id];
  assert.equal(state, "signed_out", `${id} after install: ${state} / ${detail}`);
  assert.equal(path.relative(driver.installer.target, driver.program.command), "", "Connect found a different installation");
  console.log(`${id}: installed in the user profile, detected and signed out`);
  return driver.program.command;
}

async function claude() {
  const command = await install("claude");
  // Claude's sign-in belongs to Claude Code. Connect only shows the user how to start it.
  await loginPage(command, ["auth", "login", "--claudeai"], /https:\/\/(?:claude\.ai|claude\.com|platform\.claude\.com)\/oauth\/authorize\?/);
}

async function gemini() {
  await install("gemini");
  const { signIn } = drivers.gemini;
  let opened = false;
  signIn.run = async (command, args, options) => {
    assert.deepEqual(args, ["login"]);
    await loginPage(command, args, /https:\/\/accounts\.google\.com\/[^\s]*client_id=/, options);
    opened = true;
    return { code: 1 };
  };
  await signIn.serve(providers);
  assert.ok(opened);
  assert.equal(providers.states.gemini.state, "signed_out");
}

async function chatgpt() {
  const driver = drivers.chatgpt;
  assert.equal(driver.program.command, null);
  let opened = false;
  driver.openPage = address => {
    const page = new URL(address);
    opened = page.origin + page.pathname === OPENAI.authorize && /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(page.searchParams.get("redirect_uri"));
    driver.cancelLogin();
  };
  await providers.login();
  assert.ok(driver.program.command, `Codex installation failed: ${providers.states.chatgpt.detail}`);
  const version = await run(driver.program.command, ["--version"], { env: childEnv() });
  assert.ok(version.code === 0 && version.stdout.includes(CODEX.version), "Codex did not start with the pinned version");
  assert.ok(opened && providers.states.chatgpt.detail === "cancelled", "OpenAI sign-in did not reach the browser handoff");
}

for (const test of [claude, chatgpt, gemini]) {
  try {
    await test();
    console.log(`PASS ${test.name}: sign-in started`);
  } catch (error) {
    console.error(`FAIL ${test.name}: ${error.message}`);
    process.exitCode = 1;
  }
}
providers.stop();
