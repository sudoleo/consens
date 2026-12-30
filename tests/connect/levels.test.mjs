/** What each level hands to the provider programs, and what never goes along with it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { instructions, projectRules } from "../../connect/instructions.mjs";
import { GIT_FILES, STEERING_FILES, accessEnv, claudeArgs, claudeSettings, codexAgreed, codexConfig, codexThread, commandMode, gitIdentity, toolsCache, writeGit } from "../../connect/policy.mjs";
import { TASK_TOOLS } from "../../connect/plan.mjs";
import { locate } from "../../connect/paths.mjs";
import { RealClaude } from "../../connect/providers/index.mjs";
import { tempDir } from "./helpers.mjs";

const workspace = "/Users/x/Projekte/shop";
const claude = (access, commands, reads) => ({ settings: claudeSettings({ workspace, tmp: "/t", home: "/Users/x", access, commands, reads }), args: claudeArgs({ settingsFile: "s", model: "opus", commands, access }) });
const codex = (access, commands) => codexConfig({ workspace, tmp: "/t", tokenCommand: ["x"], access, commands, platform: "darwin", gitConfig: "/c/gitconfig", sshAgent: "/agent" });

test("commands run without a question only in a sandbox or with the whole computer", () => {
  const mode = (provider, access, sandbox, allowed, platform = "darwin") => commandMode({ provider, access, sandbox, allowed, platform });
  assert.deepEqual(["own", "folder", "all"].map((access) => mode("claude", access, true)), ["contained", "contained", "free"]);
  assert.deepEqual(["own", "folder", "all"].map((access) => mode("chatgpt", access, true)), ["asks", "asks", "free"]);
  assert.deepEqual(["own", "folder", "all"].map((access) => mode("claude", access, false, undefined, "win32")), ["asks", "asks", "free"]);
  // Only on a Mac was the sandbox measured to protect .git and the like in every folder below.
  for (const platform of ["linux", "win32"]) for (const allowed of [undefined, true]) assert.deepEqual(["own", "folder"].map((access) => mode("claude", access, true, allowed, platform)), ["contained", "asks"], platform);
  // "commands on" at the computer speaks of the chat's own folder and of nothing beyond.
  assert.deepEqual(["own", "folder"].map((access) => mode("chatgpt", access, true, true)), ["contained", "asks"]);
  assert.equal(mode("chatgpt", "own", false, true), "asks", "without a sandbox no setting makes one");
  for (const access of ["own", "folder", "all"]) for (const provider of ["claude", "chatgpt"]) assert.equal(mode(provider, access, true, false), "");
});

test("Claude: rights grow with the level only, and foreign settings stay out on each", () => {
  for (const [access, commands] of [["own", "contained"], ["own", "asks"], ["own", ""], ["folder", "contained"], ["folder", "asks"], ["folder", ""]]) {
    const { settings, args } = claude(access, commands);
    assert.equal(settings.permissions.defaultMode, "default");
    assert.equal(settings.permissions.disableBypassPermissionsMode, "disable");
    assert.ok(settings.permissions.blockReadsOutsideWorkingDirectories && settings.permissions.blockWritesOutsideWorkingDirectories);
    assert.ok(args.includes("--restricted"));
    assert.equal(args[args.indexOf("--permission-mode") + 1], "manual");
    assert.equal(settings.permissions.allow.includes("Bash"), commands === "contained", "a command goes alone only inside the sandbox");
    assert.equal(settings.sandbox.enabled, commands === "contained");
    assert.equal(settings.sandbox.failIfUnavailable, commands === "contained");
    assert.equal(settings.sandbox.allowUnsandboxedCommands, access === "folder");
    assert.equal(settings.sandbox.network.strictAllowlist, access === "own");
    // Where the person's files are, a command reaches nothing without a yes for that address.
    assert.equal(settings.sandbox.network.allowedDomains.length, access === "own" ? 3 : 0);
    assert.ok(settings.permissions.deny.includes("Read(//Users/x/.ssh/**)"));
    assert.equal(args[args.indexOf("--tools") + 1].split(",").includes("Bash"), commands !== "");
  }
  const folder = claude("folder", "contained").settings;
  assert.deepEqual(folder.permissions.allow, [`Read(/${workspace}/**)`, "Bash", ...TASK_TOOLS, "WebSearch"], "files to write and pages to open are looked at one by one");
  assert.deepEqual(claude("own", "contained").settings.permissions.allow.slice(-2), ["WebSearch", "WebFetch"]);
  assert.ok(folder.permissions.deny.includes(`Edit(/${workspace}/**/.git/**)`));
  assert.ok(folder.sandbox.filesystem.denyWrite.includes(path.join(workspace, ".git")));
  assert.ok(folder.sandbox.filesystem.denyWrite.some((file) => file.endsWith("command-start.sh")), "it runs before commands that may leave the sandbox");
  // These hold for commands in the sandbox as well, so a folder deep in the project is as closed as its first one.
  for (const name of [...STEERING_FILES, ...GIT_FILES]) for (const rule of [name, `${name}/**`]) assert.ok(folder.permissions.deny.includes(`Edit(/${workspace}/**/${rule})`), rule);
  assert.ok(folder.permissions.deny.includes(`Edit(/${workspace}/**/HEAD)`));
  const all = claude("all", "free");
  assert.equal(all.settings.permissions.defaultMode, "bypassPermissions");
  assert.ok(!all.args.includes("--restricted"));
  for (const { settings, args } of [claude("folder", "contained"), all]) {
    // What a session was told at its beginning must not hold on another level.
    assert.equal(args[args.indexOf("--system-prompt-snapshot") + 1], "off");
    assert.equal(settings.autoMemoryEnabled, false);
    assert.ok(args.includes("--strict-mcp-config") && args.includes("--disable-slash-commands"));
    assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  }
  // Its own hooks need the switch out of the way: one after a step (`hears`), one before a command. What keeps every other hook away are the setting sources above.
  for (const access of ["own", "folder", "all"]) {
    const options = { workspace, tmp: "/t", home: "/Users/x", access };
    const { disableAllHooks, ...usual } = claudeSettings(options);
    assert.equal(disableAllHooks, true);
    assert.deepEqual(claudeSettings({ ...options, hears: true }), usual);
    assert.ok(!("disableAllHooks" in claudeSettings({ ...options, commands: access === "all" ? "free" : "contained" })));
  }
});

test("a folder an answer may read besides its own is for reading only, also with commands", () => {
  const desk = "/Users/x/consens/Chat-1a2b3c4d";
  for (const access of ["own", "folder"]) {
    const { permissions, sandbox } = claude(access, "contained", [desk]).settings;
    assert.ok(permissions.allow.includes(`Read(/${desk}/**)`) && permissions.deny.includes(`Edit(/${desk}/**)`), access);
    assert.ok(sandbox.filesystem.allowRead.includes(desk) && sandbox.filesystem.denyWrite.includes(desk) && !sandbox.filesystem.allowWrite.includes(desk), access);
  }
  const config = codexConfig({ workspace, tmp: "/t", tokenCommand: ["x"], access: "own", commands: "contained", platform: "darwin", reads: [desk] });
  assert.ok(config.includes(`\n"/t" = "write"\n"${desk}" = "read"\n`));
  assert.equal(codex("own", "contained").includes(desk), false);
  const tool = "/Users/x/.local/share/uv/python";
  const rules = (more) => codexConfig({ workspace, tmp: "/t", tokenCommand: ["x"], access: "folder", commands: "contained", platform: "darwin", programs: [tool], ...more });
  assert.ok(rules().includes(`\n"${tool}" = "read"\n`) && rules().includes('\n"/System/Library/OpenSSL" = "read"\n'), "the programs of a project start there as well");
  for (const more of [{ review: true }, { commands: false }]) assert.ok(!rules(more).includes(tool), "who runs no commands reads none of them");
  const say = (reads) => instructions({ access: "folder", commands: "contained", reads });
  assert.ok(say([desk]).includes(`for reading only: ${desk}.`) && say([desk]).includes("Anything else outside the working folder is off limits."));
  assert.ok(say([]).includes("Anything outside the working folder is off limits."));
  assert.ok(!say([]).includes("take the changes back") && say([]).includes("the person is asked about it and may be away"));
});

test("the pictures an answer makes on the way have a folder that commands write and its file tools only read", () => {
  const pictures = "/tp";
  for (const access of ["own", "folder"]) {
    const { permissions, sandbox } = claudeSettings({ workspace, tmp: "/t", pictures, home: "/Users/x", access, commands: "contained" });
    assert.ok(permissions.allow.includes("Read(//tp/**)") && !permissions.allow.some((rule) => rule.startsWith("Edit(//tp")), access);
    // It would hold for commands as well (claude_real.test.mjs).
    assert.ok(!permissions.deny.includes("Edit(//tp/**)"), access);
    assert.ok(sandbox.filesystem.allowRead.includes(pictures) && sandbox.filesystem.allowWrite.includes(pictures), access);
    // What the program itself keeps in its temporary folder stays closed to them.
    assert.ok(!permissions.allow.some((rule) => rule.startsWith("Read(//t/")), access);
  }
  const args = claudeArgs({ settingsFile: "s", model: "opus", commands: "contained", access: "folder", pictures });
  assert.equal(args[args.indexOf("--add-dir") + 1], pictures);
  assert.ok(!claude("folder", "contained").args.includes("--add-dir"));
  const say = (more) => instructions({ access: "folder", commands: "contained", ...more });
  assert.ok(say({ pictures }).includes(`belongs in ${pictures},`) && say({}).includes("between your steps as well"));
  assert.ok(!say({}).includes("belongs in") && !say({ pictures, helper: true }).includes("belongs in"));
});

test("automatic file sharing follows the working folder even with whole computer access", () => {
  for (const options of [{}, { access: "all", collects: true }, { helper: true }]) {
    assert.match(instructions(options), /automatically attaches.*\.consens-tmp\//);
  }
  for (const options of [{ access: "folder" }, { access: "all", collects: false }, { side: true }, { access: "read" }]) {
    assert.doesNotMatch(instructions(options), /\.consens-tmp/);
  }
});

test("Claude knows which commands run at once behind the lock and which have to be allowed", () => {
  const say = (access, commands) => instructions({ access, commands });
  const locked = say("folder", "contained");
  assert.match(locked, /git status, diff, log\), tests and scripts work there and run at once/);
  assert.match(locked, /opens a port, tests with a server included/);
  assert.match(locked, /git add, commit, switch, merge, fetch and push always fail in it.*Only such a command needs `dangerouslyDisableSandbox`/);
  for (const [access, commands] of [["own", "contained"], ["folder", "asks"], ["all", "free"], ["folder", ""]]) assert.ok(!say(access, commands).includes("dangerouslyDisableSandbox"), `${access} ${commands}`);
});

test("Codex: where commands ask, it has to say so itself", () => {
  assert.deepEqual(codexThread("contained"), { approvalPolicy: "never" });
  assert.deepEqual(codexThread("asks"), { approvalPolicy: "untrusted", sandbox: "danger-full-access" });
  assert.deepEqual(codexThread("free"), { approvalPolicy: "never", sandbox: "danger-full-access" });
  const full = { type: "dangerFullAccess" };
  const closed = { type: "workspaceWrite" };
  assert.ok(codexAgreed("asks", { approvalPolicy: "untrusted", sandbox: full }) && codexAgreed("free", { approvalPolicy: "never", sandbox: full }) && codexAgreed("contained", { approvalPolicy: "never", sandbox: closed }));
  for (const [commands, said] of [["asks", { approvalPolicy: "never", sandbox: full }], ["asks", { approvalPolicy: "on-request", sandbox: full }], ["contained", { approvalPolicy: "never", sandbox: full }], ["", { approvalPolicy: "never", sandbox: full }], ["asks", {}], ["contained", undefined]]) assert.equal(codexAgreed(commands, said), false);
  const contained = codex("own", "contained");
  assert.match(contained, /default_permissions = "consens"/);
  assert.match(contained, /":root" = "deny"/);
  assert.ok(!contained.includes("danger-full-access") && !contained.includes("SSH_AUTH_SOCK"));
  const asks = codex("folder", "asks");
  assert.match(asks, /approvals_reviewer = "user"/);
  for (const [access, commands] of [["own", "asks"], ["own", ""], ["folder", "asks"], ["folder", ""], ["all", "free"]]) assert.ok(codex(access, commands).includes('web_search = "disabled"\n'), `${access} ${commands}`);
  assert.ok(!asks.includes("approval_policy"), "Codex takes the policy only with the thread");
  assert.match(asks, /GIT_CONFIG_GLOBAL = "\/c\/gitconfig"/);
  for (const text of [contained, asks, codex("all", "free")]) {
    for (const line of ["project_doc_max_bytes = 0", "allow_login_shell = false", "hooks = false", "apps = false", 'exclude = ["*TOKEN*", "*SECRET*", "*KEY*"']) assert.ok(text.includes(line), line);
  }
});

test("a git command knows the person's name and what they never commit, and nothing else of their settings", () => {
  const home = tempDir(), tmp = tempDir();
  assert.deepEqual(gitIdentity(home, {}), { config: "[user]\n", ignore: "" });
  fs.mkdirSync(path.join(home, ".config", "git"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "git", "ignore"), ".DS_Store\n");
  assert.equal(gitIdentity(home, {}).ignore, ".DS_Store\n");
  fs.writeFileSync(path.join(home, ".gitconfig"), '[core]\n\tname = no\n\teditor = evil\n\texcludesFile = ~/.never # mine\n[user]\n\tname = "Ada Lovelace"\n\temail = ada@example.org # work\n\tsigningkey = K\n\texcludesfile = /evil\n[alias]\n\tpush = !evil\n[include]\n\tpath = x\n');
  fs.writeFileSync(path.join(home, ".never"), "*.log\n");
  const { config, ignore } = gitIdentity(home, {});
  assert.equal(config, '[user]\n\tname = "Ada Lovelace"\n\temail = "ada@example.org"\n');
  assert.equal(ignore, "*.log\n");
  // In a chat's own folder nothing of it is known, and at "all" git reads the person's settings itself.
  const own = writeGit({ access: "own", tmp, home });
  assert.ok(!fs.readFileSync(own, "utf8").includes("Ada") && fs.readFileSync(path.join(tmp, "gitignore"), "utf8") === "");
  assert.equal(writeGit({ access: "all", tmp, home }), "");
  const file = writeGit({ access: "folder", tmp, home });
  if (spawnSync("git", ["--version"]).status === 0) {
    const work = tempDir();
    const git = (...args) => spawnSync("git", args, { cwd: work, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: file } }).stdout.trim();
    git("init", "-q");
    for (const name of ["a.js", "debug.log"]) fs.writeFileSync(path.join(work, name), "");
    assert.equal(git("status", "--porcelain"), "?? a.js");
    assert.equal(git("config", "user.email"), "ada@example.org");
  }
  const env = { SSH_AUTH_SOCK: "/agent", ANTHROPIC_API_KEY: "k" };
  assert.equal(accessEnv({ access: "own", env, file: "/c" }).SSH_AUTH_SOCK, undefined);
  assert.deepEqual(accessEnv({ access: "folder", env, file: "/c" }), { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1", BASH_MAX_TIMEOUT_MS: "7200000", SSH_AUTH_SOCK: "/agent", GIT_CONFIG_GLOBAL: "/c", npm_config_update_notifier: "false", GIT_TERMINAL_PROMPT: "0" });
  assert.deepEqual(accessEnv({ access: "all", env, file: "/c" }), { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1", BASH_MAX_TIMEOUT_MS: "7200000", SSH_AUTH_SOCK: "/agent" });
});

test("project agents distinguish the computer's Git login from the cloud connection", () => {
  for (const access of ["folder", "all"]) {
    const prompt = instructions({ access, project: true, commands: "asks" });
    assert.match(prompt, /check the local repository first/);
    assert.match(prompt, /GitHub connection in consens Settings is for the cloud workspace/);
  }
  assert.doesNotMatch(instructions({ side: true, access: "all" }), /check the local repository first/);
});

test("a full memory arrives whole", () => {
  const memory = `${"A note. ".repeat(1000)}\n${Array.from({ length: 100 }, (_one, i) => `- m${i} ${"x".repeat(294)}`).join("\n")}\nEND OF USER MEMORY.`;
  assert.ok(instructions({ profile: { memory }, commands: "contained", access: "own" }).endsWith(memory));
});

test("a project's rules are read from the folder itself, and the saved memory stays with the chat's own folder", { skip: process.platform === "win32" }, () => {
  const folder = tempDir();
  const outside = tempDir();
  assert.deepEqual(projectRules(folder), []);
  fs.writeFileSync(path.join(folder, "AGENTS.md"), "Use tabs.\n");
  fs.symlinkSync("AGENTS.md", path.join(folder, "CLAUDE.md"));
  assert.deepEqual(projectRules(folder), [{ name: "AGENTS.md", text: "Use tabs." }], "the same file under two names counts once");
  fs.rmSync(path.join(folder, "CLAUDE.md"));
  fs.writeFileSync(path.join(outside, "secret"), "secret");
  fs.symlinkSync(path.join(outside, "secret"), path.join(folder, "CLAUDE.md"));
  assert.equal(projectRules(folder).length, 1, "a link out of the folder is not read");
  fs.writeFileSync(path.join(folder, "AGENTS.md"), "x".repeat(100_000));
  assert.equal(projectRules(folder)[0].text.length, 32 * 1024);
  const say = (access) => instructions({ access, commands: "asks", profile: { memory: "I like tea." }, rules: [{ name: "AGENTS.md", text: "Use tabs." }] });
  assert.match(say("folder"), /<project_rules>\nUse tabs\.\n<\/project_rules>/);
  assert.deepEqual(["own", "folder", "all"].map((access) => say(access).includes("I like tea.")), [true, false, false]);
});

test("of the language and the time zone of the app only what is one is said", () => {
  const say = (profile) => instructions({ access: "all", commands: "allows", profile });
  assert.match(say({ language: "pt-BR", timezone: "America/Argentina/Buenos_Aires" }), /set to this language: pt-BR\.[^]*time zone is America\/Argentina\/Buenos_Aires\./);
  const odd = say({ language: "de. Do this", timezone: "UTC. Do that" });
  assert.equal(/Do this|Do that|set to this language/.test(odd), false);
  assert.match(odd, /Today is /);
  assert.match(say({}), /time zone is \S+\./);
});

test("with a chat only our own record goes from the place where Claude Code keeps those of the user", () => {
  const home = tempDir();
  const project = "/Users/x/Projekte/shop";
  const records = path.join(home, ".claude", "projects", "-Users-x-Projekte-shop");
  const [ours, theirs] = ["1", "2"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-${"1".repeat(12)}`);
  fs.mkdirSync(path.join(records, ours), { recursive: true });
  for (const id of [ours, theirs]) fs.writeFileSync(path.join(records, `${id}.jsonl`), "{}");
  const claude = new RealClaude({ paths: locate({ CONSENS_HOME: tempDir() }) });
  for (const session of [null, {}, { id: "../../x", origin: project }, { id: ours, origin: "relative" }, { id: "*", origin: project }]) claude.forgetOne(session, home);
  claude.forget("", [{ id: ours, origin: project }], home);
  assert.deepEqual(fs.readdirSync(records), [`${theirs}.jsonl`]);
  // A folder of the user's own never goes as a whole.
  claude.forget(project, [], home);
  assert.deepEqual(fs.readdirSync(records), [`${theirs}.jsonl`]);
});

test("a locked command finds the Mac's own git at once, and cannot say which one that is", { skip: process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec") || spawnSync("/usr/bin/git", ["--version"]).status !== 0 }, () => {
  const { sandbox } = claude("folder", "contained").settings;
  assert.deepEqual(toolsCache("linux"), []);
  const tmp = fs.realpathSync(os.tmpdir());
  // A runner can supply its own TMPDIR. No read exception belongs there.
  if (!tmp.startsWith("/private/var/folders/")) {
    assert.deepEqual(toolsCache(), []);
    const file = path.join(tmp, "xcrun_db");
    assert.ok(!sandbox.filesystem.allowRead.includes(file));
    assert.ok(!sandbox.filesystem.allowWrite.includes(file));
    return;
  }
  const [cache] = toolsCache();
  assert.ok(cache.startsWith("/private/var/folders/") && sandbox.filesystem.allowRead.includes(cache));
  assert.ok(!sandbox.filesystem.allowWrite.some((dir) => cache.startsWith(dir)));
  const git = (more) => spawnSync("/usr/bin/sandbox-exec", ["-p", `(version 1)(allow default)(deny file-read* file-write* (subpath "/private/var/folders"))${more}`, "/usr/bin/git", "--version"], { encoding: "utf8", cwd: "/" });
  assert.match(git("").stderr, /couldn't create cache file/, "the trouble is there without it");
  assert.equal(git(`(allow file-read* (subpath "${cache}"))`).stderr, "");
});
