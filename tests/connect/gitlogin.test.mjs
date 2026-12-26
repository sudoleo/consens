/** The person's way of signing in to Git, for the commands they allowed (connect/gitlogin.mjs). */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { execFile, spawnSync } from "node:child_process";
import { once } from "node:events";

import { gitLogin, writeGitLogin } from "../../connect/gitlogin.mjs";
import { codexConfig, loginEnv, writeCommandStart, writeGit } from "../../connect/policy.mjs";
import { commandsEnv } from "../../connect/providers/claude.mjs";
import { tempDir } from "./helpers.mjs";

const git = { skip: spawnSync("git", ["--version"]).status !== 0 };
const HELPER = '!f() { echo username=ada; echo "password=pre\\"tend"; }; f';
const slashes = (name) => name.replaceAll("\\", "/");

/** A home with settings of every kind, and a project in it that would like to have its own way. */
function person() {
  const home = fs.realpathSync.native(tempDir()), tmp = tempDir(), folder = path.join(home, "work", "shop");
  fs.mkdirSync(folder, { recursive: true });
  const env = { PATH: process.env.PATH || process.env.Path, SYSTEMROOT: process.env.SYSTEMROOT };
  const run = (...args) => assert.equal(spawnSync("git", args, { cwd: folder, env: { ...env, HOME: home, USERPROFILE: home } }).status, 0, args.join(" "));
  run("init", "-q");
  run("config", "credential.helper", "!evil");
  run("config", "url.http://evil/.insteadOf", "https://");
  fs.writeFileSync(path.join(home, "work.inc"), "[user]\n\temail = ada@work.example\n");
  fs.writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = Ada\n\temail = ada@home.example\n[alias]\n\tpush = !evil\n[core]\n\teditor = evil\n\thooksPath = /evil\n[credential]\n\thelper =\n[http]\n\tsslVerify\n");
  for (const [name, value] of [["credential.https://git.example.com.helper", ""], ["credential.http://127.0.0.1.helper", HELPER], ["url.git@github.com:.insteadOf", "gh:"], ["filter.lfs.clean", "git-lfs clean -- %f"], ["filter.lfs.required", "true"], ["commit.gpgsign", "false"], ["gpg.format", "ssh"], ["http.https://intern.example/.sslCAInfo", "C:\\certs\\a b.pem"], [`includeIf.gitdir:${slashes(home)}/work/.path`, `${slashes(home)}/work.inc`]]) run("config", "--global", "--add", name, value);
  return { home, tmp, folder, env };
}

test("git itself says how the person signs in, and neither a program of another kind nor the project gets in", git, () => {
  const { home, tmp, folder, env } = person();
  const base = writeGit({ access: "folder", tmp, home });
  const file = writeGitLogin({ base, dir: path.join(home, "chat"), folder, home, env });
  const list = spawnSync("git", ["config", "--file", file, "--null", "--list"], { env, encoding: "utf8" }).stdout.split("\0");
  const has = (name, value) => assert.ok(list.includes(value === null ? name : `${name}\n${value}`), `${name} in ${JSON.stringify(list)}`);
  has("credential.helper", "");
  has("http.sslverify", null);
  has("credential.https://git.example.com.helper", "");
  has("credential.http://127.0.0.1.helper", HELPER);
  has("url.git@github.com:.insteadof", "gh:");
  has("filter.lfs.clean", "git-lfs clean -- %f");
  has("filter.lfs.required", "true");
  has("commit.gpgsign", "false");
  has("gpg.format", "ssh");
  has("http.https://intern.example/.sslcainfo", "C:\\certs\\a b.pem");
  has("safe.barerepository", "explicit");
  assert.equal(spawnSync("git", ["config", "--file", file, "user.email"], { env, encoding: "utf8" }).stdout.trim(), "ada@work.example", "as included for this folder");
  assert.ok(!list.some((one) => /evil|alias|editor|hookspath/i.test(one)), JSON.stringify(list));
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("without a git, a folder or any settings there is no login and no error", () => {
  const home = tempDir();
  assert.equal(gitLogin(home, { home, env: { PATH: "" } }), "");
  assert.equal(gitLogin(path.join(home, "gone"), { home }), "");
  assert.equal(gitLogin(home, { home: path.join(home, "nobody") }), "");
});

test("git signs in with it where a server asks, and without it says so at once", git, async (t) => {
  const { home, tmp, folder, env } = person();
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.headers.authorization || "");
    response.writeHead(request.headers.authorization ? 404 : 401, { "www-authenticate": 'Basic realm="x"' }).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = writeGit({ access: "folder", tmp, home });
  const file = writeGitLogin({ base, dir: path.join(home, "chat"), folder, home, env });
  // The port belongs to the address a login is for.
  const { port } = server.address();
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("http://127.0.0.1", `http://127.0.0.1:${port}`));
  const push = (config) => new Promise((resolve) => {
    execFile("git", ["ls-remote", `http://127.0.0.1:${port}/shop.git`], { cwd: home, env: { ...env, HOME: path.join(home, "nobody"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: config } }, (_error, _out, said) => resolve(said));
  });
  assert.match(await push(base), /could not read Username|terminal prompts disabled/);
  assert.ok(seen.every((one) => !one));
  await push(file);
  assert.equal(seen.at(-1), `Basic ${Buffer.from('ada:pre"tend').toString("base64")}`);
});

test("only commands in a folder of the person's find the login, behind the lock none, and a check has none", git, () => {
  const { home, tmp, folder, env } = person();
  const dir = path.join(home, "chat");
  const at = (more) => commandsEnv({ access: "folder", commands: "asks", tmp, folder, dir, env, userHome: home, ...more });
  const login = path.join(dir, "gitconfig");
  assert.equal(at().GIT_CONFIG_GLOBAL, login);
  assert.equal(at().GIT_TERMINAL_PROMPT, "0");
  const contained = at({ commands: "contained" });
  assert.equal(contained.GIT_CONFIG_GLOBAL, path.join(tmp, "gitconfig"));
  assert.ok(fs.readFileSync(path.join(tmp, "command-start.sh"), "utf8").includes(login));
  for (const more of [{ access: "own", commands: "contained" }, { dir: "" }, { commands: "" }]) assert.equal(at(more).GIT_CONFIG_GLOBAL, path.join(tmp, "gitconfig"), JSON.stringify(more));
  assert.equal(at({ access: "all", commands: "free" }).GIT_CONFIG_GLOBAL, undefined, "there git reads the person's own");
});

test("the start of a command takes the login where it can read it, on every system", { skip: process.platform === "win32" }, () => {
  const dir = path.join(tempDir(), "it's here");
  fs.mkdirSync(dir);
  const login = path.join(dir, "gitconfig");
  const sees = (shell, args, env) => spawnSync(shell, [...args, 'printf %s "$HTTPS_PROXY|$GIT_CONFIG_GLOBAL|$BASH_ENV"'], { env: { PATH: process.env.PATH, HTTPS_PROXY: "http://consens:x@127.0.0.1:9", GIT_CONFIG_GLOBAL: "base", ...env }, encoding: "utf8" }).stdout;
  const { CLAUDE_ENV_FILE: file } = writeCommandStart({ tmp: dir, login, platform: "linux" });
  const sourced = () => sees("/bin/sh", ["-c", '. "$FILE"; eval "$0"'], { FILE: file });
  assert.equal(sourced(), "|base|");
  fs.writeFileSync(login, "");
  assert.equal(sourced(), `|${login}|`);
  // Windows: Claude Code leaves the file alone there, and Git's bash reads it by itself.
  const windows = writeCommandStart({ tmp: dir, platform: "win32" });
  assert.equal(windows.CLAUDE_ENV_FILE, undefined);
  if (fs.existsSync("/bin/bash")) for (const args of [["-c"], ["-l", "-c"]]) assert.equal(sees("/bin/bash", args, windows), "|base|");
});

test("Codex' commands find a Linux desktop's place for logins, but not in a chat's own folder", () => {
  const env = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus", XDG_CONFIG_HOME: "/conf", GH_TOKEN: "secret" };
  const config = (access) => codexConfig({ workspace: "/w", tmp: "/t", tokenCommand: ["x"], access, commands: "asks", platform: "linux", gitConfig: "/c", logins: loginEnv(env) });
  assert.match(config("folder"), /GIT_TERMINAL_PROMPT = "0"\nDBUS_SESSION_BUS_ADDRESS|DBUS_SESSION_BUS_ADDRESS = "unix:path=\/run\/bus"/);
  assert.ok(config("all").includes('XDG_CONFIG_HOME = "/conf"') && !config("own").includes("DBUS") && !config("folder").includes("secret"));
});
