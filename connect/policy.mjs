/**
 * What an answer may touch on this computer. Only this file decides that:
 * nothing in here takes a value from the server except a model name and an
 * effort, and both are checked against a fixed shape. `access` comes from
 * access.mjs, which gives out no more than a person at the computer granted.
 * Only runs.mjs can narrow that to "read" for one helper, on every start.
 *
 * `commands` says how commands run:
 *   ""           not at all
 *   "contained"  in the provider's own sandbox, without a question
 *   "confined"   only in the sandbox, with no way to request an exception
 *   "asks"       with the user's rights, each after a yes (asking.mjs)
 *   "free"       with the user's rights, on "all" only
 *
 * `reads` are folders an answer may read besides its own, also with commands,
 * and never write. They come from runs.mjs (`readable`), which lets through
 * only what this program made itself.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { writePrivate } from "./paths.mjs";
import { TASK_TOOLS } from "./plan.mjs";
import { toolchains } from "./toolchains.mjs";

const MODEL = /^[a-z0-9][a-z0-9._-]{0,63}(\[1m\])?$/i;
/** OpenAI's Persistent: the model goes on by itself until the goal is reached, for hours or days, and waits in between. */
export const LASTING = "persistent";
const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", LASTING]);

export const validModel = (value) => typeof value === "string" && MODEL.test(value);
export const validEffort = (value) => EFFORTS.has(value);
/** What others take over from a chat: a helper, a task or a check that never ends by itself is nothing anybody asked for. `none` is what stands for "as the model does by itself" there. */
export const passedOn = (effort, none = "default") => (effort === LASTING ? none : effort);

/** Commands may fetch packages, nothing else. Reading the web is the job of the search and fetch tools. */
export const COMMAND_HOSTS = ["pypi.org", "files.pythonhosted.org", "registry.npmjs.org"];

const range = (from, to, make) => Array.from({ length: to - from + 1 }, (_, i) => make(from + i));

/** Claude Code matches `*` between two dots only, so every octet needs its own. */
export const PRIVATE_HOSTS = [
  "localhost", "*.localhost", "*.local", "*.lan", "*.home", "*.home.arpa", "*.internal", "*.intranet",
  "fritz.box", "*.fritz.box",
  "0.*.*.*", "127.*.*.*", "10.*.*.*", "192.168.*.*", "169.254.*.*",
  ...range(16, 31, (n) => `172.${n}.*.*`),
  ...range(64, 127, (n) => `100.${n}.*.*`),
];

/**
 * An allowlist, not a list of known secrets: whatever else sits in the user's
 * environment (keys, tokens, ANTHROPIC_API_KEY, which would change who pays)
 * never reaches a provider program.
 */
const PASS = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TZ", "TMPDIR", "TERM",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
  "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY",
  "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "USERNAME",
  "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
  "PROGRAMW6432", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
]);

export function childEnv(source = process.env, extra = {}) {
  const env = {};
  for (const [name, value] of Object.entries(source)) {
    const known = PASS.has(name) || (process.platform === "win32" && PASS.has(name.toUpperCase()));
    if (known || /^LC_[A-Z]+$/.test(name)) env[name] = value;
  }
  return { ...env, ...extra };
}

/** This program's own door on 127.0.0.1 is never asked for through a proxy of the user's, which may be another computer. */
export function besideProxy(env) {
  const direct = [env.NO_PROXY || env.no_proxy, "127.0.0.1"].filter(Boolean).join(",");
  return { NO_PROXY: direct, no_proxy: direct };
}

/** Longer than any answer. How long a helper may take is up to the watch every answer has (runs.mjs). */
const TOOL_WAIT = 24 * 3600;
/** How much of a result Codex passes on to its model, as much as Claude Code does. Without it about 12,000 bytes arrive, a third of what helpers.mjs may return. */
const TOOL_TOKENS = 25_000;

/** What the agent of a chat can do with helpers (helpers.mjs), and last what helpers have among themselves (together.mjs). */
const HELPER_TOOLS = ["delegate", "wait_for_helpers", "message_helper", "stop_helper", "review_helper", "helpers_at_work"];
/** And with programs that go on after its answer (projects_tool.mjs). */
const PROJECT_TOOLS = ["start_project", "running_project"];
/** And with the page of such a program (looks.mjs). */
const PAGE_TOOLS = ["look_at_page", "act_on_page", "show_in_browser"];
/** And with the iOS simulator (simulator_tool.mjs). */
const SIMULATOR_TOOLS = ["run_in_simulator", "use_simulator"];
/** And with this computer itself (computer_tool.mjs). */
const COMPUTER_TOOLS = ["look_at_computer", "use_computer"];
/** And with the image model of consens (pictures.mjs). */
const PICTURE_TOOLS = ["create_image"];
/** And with the person's cloud computer (cloud.mjs). */
const CLOUD_TOOLS = ["use_cloud_computer"];
/** And with the person's memory at consens (memory.mjs). */
const MEMORY_TOOLS = ["update_memory"];
/** And for what consens.io itself can do (handbook.mjs). */
const HANDBOOK_TOOLS = ["read_handbook"];
/** And for tasks at set times (planned_tool.mjs). */
const SCHEDULE_TOOLS = ["prepare_schedule", "nothing_new"];
/** And with the person's other chats (chats_tool.mjs). */
const CHAT_TOOLS = ["list_chats", "search_chats", "read_chat", "message_chat", "start_chat", "merge_chat", "post_update"];
/** And for asking to work beyond the folder (access_tool.mjs), and for finding the one to work in (folder_tool.mjs). */
const FOLDER_TOOL = "work_in_folder";
const ACCESS_TOOLS = ["ask_for_access", FOLDER_TOOL];
/** And for pictures it shows while it works (show_tool.mjs). */
const SHOW_TOOLS = ["show_pictures"];
/** And for words that have to reach the person whole while it works (tell_tool.mjs). */
export const TELL_TOOL = "tell_person";
/** And for questions the person answers once the answer is over (questions.mjs). */
const QUESTION_TOOLS = ["leave_questions"];
/** And for what the person's plans have left (limits_tool.mjs). */
const LIMIT_TOOLS = ["plan_limits"];
/** What the chat that coordinates a project has of them (coordinate.mjs): work in the project is done in the chats it begins. */
export const COORDINATING = [...CHAT_TOOLS, FOLDER_TOOL, ...HANDBOOK_TOOLS, ...SHOW_TOOLS, TELL_TOOL, ...QUESTION_TOOLS, ...PICTURE_TOOLS, ...SCHEDULE_TOOLS, ...LIMIT_TOOLS];
/** All tools of this program (toolbox.mjs). None of them asks: each one checks for itself what the chat may do. */
export const OWN_TOOLS = [...HELPER_TOOLS, ...PROJECT_TOOLS, ...PAGE_TOOLS, ...SIMULATOR_TOOLS, ...COMPUTER_TOOLS, ...PICTURE_TOOLS, ...CLOUD_TOOLS, ...MEMORY_TOOLS, ...HANDBOOK_TOOLS, ...SCHEDULE_TOOLS, ...CHAT_TOOLS, ...ACCESS_TOOLS, ...SHOW_TOOLS, TELL_TOOL, ...QUESTION_TOOLS, ...LIMIT_TOOLS];

/**
 * Which way commands go. `allowed` is what the person at the computer set by
 * hand, if anything. In a folder of theirs Claude Code's sandbox has to keep
 * commands away from what steers later answers and git, in every folder below
 * as well. That was measured on a Mac only, so elsewhere each one asks, and so
 * does each one of a program whose sandbox nobody measured.
 */
export function commandMode({ provider, access = "own", sandbox, allowed, platform = process.platform }) {
  if (allowed === false || access === "read") return "";
  if (access === "all") return "free";
  if (!sandbox) return "asks";
  if (provider === "claude") return access === "own" || platform === "darwin" ? "contained" : "asks";
  if (provider === "chatgpt") return access === "own" && (allowed === true || containedByDefault(provider, platform)) ? "contained" : "asks";
  return "asks";
}

/** Without it git takes any folder with the right files in it for a repository, and its config names programs to run. */
const GIT_SAFE = "[safe]\n\tbareRepository = explicit\n";
const GIT_CONFIG = "gitconfig";
const GIT_IGNORE = "gitignore";
const COMMAND_START = "command-start.sh";
const IGNORE_BYTES = 64 * 1024;

const read = (file, most = Infinity) => {
  try {
    const { size } = fs.statSync(file);
    return size <= most ? fs.readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
};

/**
 * What a git command needs to know of the person: who they are, and which files
 * they never commit. The rest of their settings can name programs to run. Read
 * here, because on a Mac without the developer tools `git` opens a window.
 */
export function gitIdentity(home = os.homedir(), env = process.env) {
  const found = {};
  let ignored = "";
  let section = "";
  for (const line of read(path.join(home, ".gitconfig")).split(/\r?\n/)) {
    section = /^\s*\[\s*([^\]]+?)\s*\]/.exec(line)?.[1].toLowerCase() ?? section;
    const [, name, value] = /^\s*(name|email|excludesfile)\s*=\s*"?([^"\\#;]*?)"?\s*(?:[#;].*)?$/i.exec(line) || [];
    if (section === "user" && value && /^(name|email)$/i.test(name)) found[name.toLowerCase()] = value;
    if (section === "core" && value && /^excludesfile$/i.test(name)) ignored = value.replace(/^~(?=[\\/])/, home);
  }
  if (!path.isAbsolute(ignored)) ignored = path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "git", "ignore");
  return { config: `[user]\n${Object.entries(found).map(([name, value]) => `\t${name} = "${value}"\n`).join("")}`, ignore: read(ignored, IGNORE_BYTES) };
}

/**
 * Writes what git reads instead of the person's own settings and returns the
 * file, "" where it may read those. Two files and not the null device: git on
 * Windows refuses that one, and without a list of its own git looks for the
 * person's, which a locked command cannot read and complains about each time.
 */
export function writeGit({ access, tmp, home }) {
  if (access === "all") return "";
  const { config, ignore } = access === "folder" ? gitIdentity(home) : { config: "", ignore: "" };
  const [file, list] = [path.join(tmp, GIT_CONFIG), path.join(tmp, GIT_IGNORE)];
  writePrivate(list, ignore);
  // Forward slashes: in git's own files a backslash begins an escape.
  writePrivate(file, `${GIT_SAFE}[core]\n\texcludesFile = "${list.replaceAll("\\", "/")}"\n${config}`);
  return file;
}

/**
 * Where a Mac remembers which program stands behind `/usr/bin/git` and the
 * like. A command that cannot read it looks for the program anew each time:
 * half a second, and two errors in front of what git says. For reading only,
 * because whoever writes it decides what the person's next `git` starts.
 */
export function toolsCache(platform = process.platform, tmp = os.tmpdir()) {
  if (platform !== "darwin") return [];
  try {
    const real = fs.realpathSync(tmp);
    return real.startsWith("/private/var/folders/") ? [path.join(real, "xcrun_db")] : [];
  } catch {
    return [];
  }
}

/**
 * Writes what runs before each of Claude Code's commands and returns the
 * variable that names it. The way out for the pages it reads (guard.mjs) is a
 * proxy in its environment, which commands inherit, and that one refuses plain
 * http and everything in the person's own network. Behind the lock the sandbox
 * has put its own proxy there, which stays. `login` is what `writeGitLogin`
 * returned, for a Claude Code whose commands run on both sides of the lock:
 * behind it the file cannot be read, and git would stop at it.
 *
 * On Windows Claude Code does not run CLAUDE_ENV_FILE. There every command goes
 * through Git's bash, which has a variable of its own for this.
 */
export function writeCommandStart({ tmp, login = "", platform = process.platform }) {
  const file = path.join(tmp, COMMAND_START);
  const name = `'${login.replaceAll("'", "'\\''")}'`;
  writePrivate(file, [
    'case "${HTTPS_PROXY:-}" in "http://consens:"*) unset HTTPS_PROXY HTTP_PROXY https_proxy http_proxy NO_PROXY no_proxy ;; esac',
    ...(login ? [`if [ -r ${name} ]; then export GIT_CONFIG_GLOBAL=${name}; fi`] : []),
    "unset BASH_ENV\n",
  ].join("\n"));
  // Bash expands the name, and a backslash would be gone. As the first shell with a socket for its input it would take itself for a remote login and not read the file.
  return platform === "win32" ? { BASH_ENV: file.replaceAll("\\", "/").replace(/[$`]/g, "\\$&"), SHLVL: "1" } : { CLAUDE_ENV_FILE: file };
}

/** Where on a Linux desktop a login is kept and found. Codex passes none of it on to commands. */
export const loginEnv = (env = process.env) => Object.fromEntries(["XDG_CONFIG_HOME", "GH_CONFIG_DIR", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY"].filter((name) => env[name]).map((name) => [name, env[name]]));

/** A build of a game or an app can take an hour. Without it Claude Code lets the model ask for 10 minutes, puts what takes longer into its background and ends it there. */
export const LONGEST_COMMAND = 2 * 3600_000;

/** Nobody sits at a command's terminal. Without a login git says so at once instead of waiting for a name. */
const NO_PROMPT = { GIT_TERMINAL_PROMPT: "0" };

/** What Claude Code's commands find: the variables that differ by what a chat may do, and where each one begins. `file` is what `writeGit` returned. */
export function accessEnv({ access, env = process.env, file }) {
  // Always in the folder. After a `cd` a question would otherwise name another place than the command runs in.
  const begin = { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1", BASH_MAX_TIMEOUT_MS: String(LONGEST_COMMAND) };
  const agent = access !== "own" && access !== "read" && env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: env.SSH_AUTH_SOCK } : {};
  // npm looks for a newer npm with every command. Behind the lock each `npm test` would ask the person about an address nobody needs.
  return { ...begin, ...agent, ...(access === "all" ? {} : { GIT_CONFIG_GLOBAL: file, npm_config_update_notifier: "false", ...NO_PROMPT }) };
}

/** `//path` is Claude Code's spelling of an absolute path in Read and Edit rules, and `//c/path` the one with a drive. Any other matches nothing. */
export const rulePath = (dir, platform = process.platform) => (platform === "win32"
  ? `/${dir.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)}` : `/${dir}`);

/** Files that would steer a later run if a web page talked the model into writing them. */
export const STEERING_FILES = [
  "CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.override.md", "GEMINI.md", ".mcp.json", ".claude", ".codex", ".gemini", ".agents", ".agent",
];

/** The same for git in a folder of the user's: a command the person allows would run what these name. */
export const GIT_FILES = [".git", ".husky", ".githooks"];

/** A rule against these holds even for a command that may leave the sandbox, so nobody is asked about them. Not ~/.claude: Claude Code reads long results of its own from there. */
const KEY_PLACES = [".ssh", ".aws", ".gnupg", ".consens", ".codex", ".kube", ".docker", "Library/Keychains"];

const PRIVATE = {
  claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md", "**/.claude/**"],
  autoMemoryEnabled: false,
};

/**
 * Hooks of the person's or a project's are not read at all, as no settings of
 * theirs are (`--setting-sources ""`). `own`: this program has some of its own
 * (claude.mjs), which the switch would turn off as well.
 */
const privateFor = (own) => ({ ...PRIVATE, ...(own ? {} : { disableAllHooks: true }) });

/** `pictures`: beside `tmp`, never in it. Its files are read without the sandbox, and a command could put a link in the place of a folder it may write beside. */
export function claudeSettings({ workspace, tmp, home = os.homedir(), commands: given, access = "own", reads = [], pictures = "", hears = false, delegate = false, programs = toolchains({ home }) }) {
  const own = hears || Boolean(given);
  if (access === "all") return { permissions: { defaultMode: "bypassPermissions" }, sandbox: { enabled: false }, ...privateFor(own) };
  const rule = rulePath(workspace);
  if (access === "read") return {
    permissions: {
      defaultMode: "default", disableBypassPermissionsMode: "disable",
      blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true,
      allow: [`Read(${rule}/**)`, "WebSearch"],
      deny: ["Edit", "Write", "Bash", "WebFetch", ...KEY_PLACES.map((name) => `Read(${rulePath(path.join(home, name))}/**)`)],
    },
    ...privateFor(false),
  };
  const asks = given === "asks";
  const commands = Boolean(given) && !asks;
  const project = access === "folder";
  const locked = project ? [...STEERING_FILES, ...GIT_FILES] : STEERING_FILES;
  return {
    permissions: {
      // Whatever would ask comes to asking.mjs, which says no to all but the few things it knows.
      defaultMode: "default",
      disableBypassPermissionsMode: "disable",
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      // In the person's folder asking.mjs looks at every file that is to be written and every page that is to be opened.
      allow: [`Read(${rule}/**)`, ...[...reads, ...(pictures ? [pictures] : [])].map((dir) => `Read(${rulePath(dir)}/**)`), ...(project ? [] : [`Edit(${rule}/**)`]), ...(commands ? ["Bash"] : []), ...TASK_TOOLS, "WebSearch", ...(project ? [] : ["WebFetch"]), ...(delegate ? OWN_TOOLS.map((name) => `mcp__consens__${name}`) : [])],
      ...(asks ? { ask: ["Bash"] } : {}),
      deny: [
        ...PRIVATE_HOSTS.map((host) => `WebFetch(domain:${host})`),
        ...KEY_PLACES.map((name) => `Read(${rulePath(path.join(home, name))}/**)`),
        ...(project ? locked.flatMap((name) => [`Edit(${rule}/**/${name})`, `Edit(${rule}/**/${name}/**)`]) : []),
        ...(project ? [`Edit(${rule}/**/HEAD)`] : []),
        // Not for `pictures`: Claude Code holds commands to these rules too, over `allowWrite`. What its file tools want to write there claudePermission refuses.
        ...reads.map((dir) => `Edit(${rulePath(dir)}/**)`),
      ],
    },
    sandbox: {
      enabled: commands,
      failIfUnavailable: commands,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: project && given !== "confined",
      excludedCommands: [],
      filesystem: {
        denyRead: [home, "/tmp", "/private/tmp", "/private/var/folders", "/var/tmp", "/private/var/tmp"],
        allowRead: [workspace, tmp, ...(pictures ? [pictures] : []), ...toolsCache(), ...programs, ...reads],
        allowWrite: [tmp, ...(pictures ? [pictures] : [])],
        // The rules above for `Edit` hold for commands as well and name these in every folder below; here stands what has to hold without them.
        // A command that may leave the sandbox later reads the file for git as well.
        denyWrite: [...locked.map((name) => path.join(workspace, name)), path.join(tmp, GIT_CONFIG), path.join(tmp, GIT_IGNORE), path.join(tmp, COMMAND_START), ...reads],
      },
      network: {
        // An address can carry away what a command has read. Where that are the person's files, each one is asked about once.
        allowedDomains: project ? [] : COMMAND_HOSTS.map((host) => `${host}:443`),
        strictAllowlist: !project,
        allowLocalBinding: false,
        allowAllUnixSockets: false,
      },
      credentials: { preset: "standard" },
    },
    ...privateFor(own),
  };
}

/**
 * The file for --mcp-config: the token must not stand in the arguments, which
 * every user of the computer can read. `timeout` also raises the five minutes
 * after which Claude Code gives up on a silent call. With `alwaysLoad` the tool
 * is there from the first question on, and not behind a search for tools.
 */
export const claudeTools = ({ url, token }) => ({
  mcpServers: { consens: { type: "http", url, headers: { Authorization: `Bearer ${token}` }, timeout: TOOL_WAIT * 1000, alwaysLoad: true, discoveryCache: false } },
});

const READER_TOOLS = ["Read", "WebSearch", "AskUserQuestion"];

/** Claude Code reports its actual tools and permission mode with each answer. */
export function claudeReadsOnly({ tools, permissionMode, mcp_servers: servers }) {
  return permissionMode === "default" && Array.isArray(servers) && !servers.length
    && Array.isArray(tools) && tools.includes("Read") && tools.every((tool) => READER_TOOLS.includes(tool));
}

/** `shorten`: this one only gets the word "/compact" (shorten.mjs), which Claude Code takes for itself where its commands are on. Nothing the model gets to see is another. */
export function claudeArgs({ settingsFile, promptFile, toolsFile, model, effort, session, commands, access = "own", reads = [], pictures = "", pages = true, shorten = false }) {
  const tools = access === "read" ? READER_TOOLS : ["Read", "Write", "Edit", ...(commands ? ["Bash"] : []), "WebSearch", ...(pages ? ["WebFetch"] : []), "AskUserQuestion", ...TASK_TOOLS];
  const all = access === "all";
  return [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    // Without asking for them, thoughts stay unsaid (`display`: "updates") and the page has nothing to show for minutes.
    "--include-partial-messages", "--replay-user-messages", "--thinking-display", "summarized",
    ...(all ? [] : ["--restricted"]), "--setting-sources", "", "--strict-mcp-config", ...(shorten ? [] : ["--disable-slash-commands"]), "--no-chrome",
    "--permission-mode", all ? "bypassPermissions" : "manual", "--permission-prompt-tool", "stdio",
    "--tools", tools.join(","),
    "--settings", settingsFile,
    // The rules alone do not open a folder. This would for writing as well, which the rules forbid.
    ...[...reads, ...(pictures ? [pictures] : [])].flatMap((dir) => ["--add-dir", dir]),
    ...(promptFile ? ["--append-system-prompt-file", promptFile] : []),
    ...(toolsFile ? ["--mcp-config", toolsFile] : []),
    // Else a resumed session goes on with the text it began with, its level, model and the person's memory included.
    "--system-prompt-snapshot", "off",
    "--model", model,
    ...(effort ? ["--effort", effort] : []),
    ...(session ? ["--resume", session] : []),
  ];
}

/**
 * Reading over an answer needs its text and nothing of this computer: one tool,
 * the search at Anthropic. It opens no address, so an answer that talks the
 * reviewer into something has no way out. "@file" in the text would otherwise
 * be put into the question by Claude Code itself.
 */
export function claudeReviewSettings({ search = true } = {}) {
  return {
    permissions: {
      defaultMode: "dontAsk", disableBypassPermissionsMode: "disable",
      blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true,
      allow: search ? ["WebSearch"] : [], deny: ["Read", "Edit", "Write", "Bash", "WebFetch", ...(search ? [] : ["WebSearch"])],
    },
    ...privateFor(false),
  };
}

/** `side`: a question on the side (beside.mjs) can do as little, but the person reads along while it is written. */
export const claudeReviewArgs = ({ settingsFile, promptFile, model, effort, side = false, search = true }) => [
  "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--replay-user-messages", ...(side ? ["--include-partial-messages"] : []),
  "--restricted", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-chrome", "--no-session-persistence",
  "--permission-mode", "dontAsk", "--permission-prompts", "none",
  "--tools", search ? "WebSearch" : "",
  "--settings", settingsFile,
  "--system-prompt-file", promptFile,
  "--model", model,
  ...(effort ? ["--effort", effort] : []),
];

/**
 * Mending an answer needs the conversation it came from and nothing else. The
 * tools stay named as they were, because another list would make the plan pay
 * for reading the whole conversation anew; each one asks, and nobody says yes.
 */
export function claudeMendSettings(options) {
  const { permissions, sandbox } = claudeSettings({ ...options, access: "own" });
  const helpers = options.delegate ? OWN_TOOLS.map((name) => `mcp__consens__${name}`) : [];
  return {
    permissions: { ...permissions, allow: [], ask: ["Read", "Write", "Edit", "Bash", "WebSearch", "WebFetch", ...TASK_TOOLS, ...helpers] },
    sandbox: { ...sandbox, autoAllowBashIfSandboxed: false },
    ...privateFor(false),
  };
}

/** On a copy that is never written down: the provider's own record of the chat stays as it is. */
export const claudeMendArgs = (options) => [...claudeArgs({ ...options, access: "own", pages: options.pages || options.access === "all" }), "--fork-session", "--no-session-persistence"];

/**
 * Where the provider's own sandbox was measured to keep commands away from the
 * user's secrets. Codex on macOS keeps them out of files, network and keychain,
 * but lets a command read the environment of the user's other programs
 * (sysctl KERN_PROCARGS2), and people keep keys there. Claude Code has no
 * sandbox on native Windows, Codex' one there is unmeasured. Elsewhere every
 * command asks, unless the person at this computer decided otherwise
 * (`consens-connect commands on`).
 */
export function containedByDefault(provider, platform = process.platform) {
  if (platform === "win32") return false;
  return provider === "claude" || (provider === "chatgpt" && platform !== "darwin");
}

/**
 * The settings of Google's `agy` for one chat, in a folder of the chat's own.
 * Of two rules the stricter one holds: deny, ask, allow. Whatever asks comes to
 * asking.mjs, which says no to all but the few things it knows, so also every
 * change of a file is asked about here. Its sandbox stays off: nobody measured
 * it, and a command that asks runs with the user's rights for every provider.
 *
 * `~/.consens` is no key place for it: there it keeps the descriptions of the
 * tools of this program, which its model has to read. Everything else in it
 * lies outside the chat's folder and asks.
 *
 * `useG1Credits`: what is not covered by the plan is not to be bought.
 */
export function geminiSettings({ home = os.homedir(), commands = "", access = "own", reads = [], review = false }) {
  const keys = [...KEY_PLACES.filter((name) => name !== ".consens"), ".gemini"].map((name) => `read_file(${path.join(home, name)})`);
  let permissions = {
    allow: ["mcp(consens/*)", ...reads.map((dir) => `read_file(${dir})`)],
    ask: [...(commands ? ["command(*)"] : []), "write_file(*)", "read_url(*)"],
    deny: [...(commands ? [] : ["command(*)"]), "execute_url(*)", ...keys],
  };
  if (access === "all") permissions = { allow: ["mcp(consens/*)", "command(*)", "read_file(*)", "write_file(*)", "read_url(*)"], ask: [], deny: [] };
  if (review || access === "read") permissions = { allow: [], ask: [], deny: ["command(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)", ...(review ? ["read_file(*)"] : keys)] };
  return { agentMode: "", toolPermission: "request-review", enableTerminalSandbox: false, allowNonWorkspaceAccess: access === "all" && !review, useG1Credits: false, trustedWorkspaces: [], permissions };
}

/** What its commands find. `file` is what `writeGit` returned. */
export const geminiEnv = ({ access, env = process.env, file }) => ({
  ...(access !== "own" && access !== "read" && env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: env.SSH_AUTH_SOCK } : {}),
  ...(access === "all" ? {} : { GIT_CONFIG_GLOBAL: file, ...NO_PROMPT }),
});

const toml = (value) => JSON.stringify(value);

const CODEX_OFF = [
  "apps", "plugins", "remote_plugin", "plugin_sharing", "hooks", "memories", "goals",
  "browser_use", "browser_use_external", "browser_use_full_cdp_access", "in_app_browser", "computer_use",
  "image_generation", "shell_snapshot", "skill_mcp_dependency_install", "tool_suggest", "daemon_auto_start",
  "daemon_updates", "external_agent_memory_import", "workspace_dependencies",
];

/**
 * Codex' own limits only hold as a whole: with a profile that forbids reading
 * elsewhere, a command the person allowed stays locked in all the same
 * (measured). So where commands ask, they run with the user's rights, and the
 * question before each one is the lock. Codex takes "untrusted" only for a
 * thread, not in its config.toml, which is why `codexThread` asks for it and
 * `codexAgreed` checks that Codex really does it.
 */
const open = (commands) => commands === "asks" || commands === "free";
export const codexThread = (commands) => ({ approvalPolicy: commands === "asks" ? "untrusted" : "never", ...(open(commands) ? { sandbox: "danger-full-access" } : {}) });
export function codexAgreed(commands, { approvalPolicy, sandbox } = {}, access = "own") {
  if (access === "read") return !commands && approvalPolicy === "never" && sandbox?.type === "readOnly" && sandbox.networkAccess === false;
  return approvalPolicy === codexThread(commands).approvalPolicy && (sandbox?.type === "dangerFullAccess") === open(commands);
}

/**
 * config.toml of our own CODEX_HOME. The built-in `workspace-write` reads the
 * whole computer, so the profile starts from "deny everything" and opens the
 * chat folder and the system's own tools. `tmp` replaces /tmp, which other
 * programs and users share; here-documents need some writable folder there.
 *
 * Codex refuses the whole file for one path that is not absolute, and on
 * Windows "/var/tmp" is none.
 *
 * The token comes from a command instead of `env_key`: on macOS any program of
 * the same user, also a sandboxed one, can read another program's environment.
 * For the same reason the token for `tools` stands here, in a file commands
 * cannot read, and not in the environment (`bearer_token_env_var`).
 *
 * `review`: for reading over an answer. Nothing can be written and no picture
 * opened. `mend`: for mending one, the same.
 *
 * Codex' own tool for a question goes on without waiting for the answer, and
 * what it asks comes as one more message. Here it has `ask_user` for that.
 *
 * `web_search`: Codex itself never searches. It leaves the built-in search out
 * for the current models, and OpenAI refuses this sign-in at the address of the
 * one Codex has instead. The search is a tool of this program (websearch.mjs),
 * and no model ever has two of them.
 *
 * `lasting`: only Persistent may wait with Codex' own tool, up to twelve hours
 * at a time. Everywhere else a command that waits is seen as one.
 */
export function codexConfig({ workspace, tmp, tokenCommand, commands, access = "own", reads = [], programs = [], tools = null, review: checks = false, mend = false, lasting = false, baseUrl = "https://api.openai.com/v1", platform = process.platform, gitConfig = "", sshAgent = "", logins = {} }) {
  const locked = access === "folder" ? [...STEERING_FILES, ...GIT_FILES] : STEERING_FILES;
  const review = checks || mend || access === "read";
  if (access === "read" && (commands || tools)) throw Object.assign(new Error("policy"), { code: "sandbox_unavailable" });
  return `# Written by consens-connect before every start. Changes are overwritten.
model_provider = "openai_chatgpt_plan"
${open(commands) ? 'sandbox_mode = "danger-full-access"' : 'default_permissions = "consens"'}
${commands === "asks" ? 'approvals_reviewer = "user"' : 'approval_policy = "never"'}
web_search = "disabled"
project_doc_max_bytes = 0
project_doc_fallback_filenames = []
project_root_markers = []
allow_login_shell = false
check_for_update_on_startup = false
cli_auth_credentials_store = "file"
model_reasoning_summary = "auto"

[model_providers.openai_chatgpt_plan]
name = "ChatGPT plan"
base_url = ${toml(baseUrl)}
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false

[model_providers.openai_chatgpt_plan.auth]
command = ${toml(tokenCommand[0])}
args = ${toml(tokenCommand.slice(1))}
timeout_ms = 30000
refresh_interval_ms = 300000

[features]
network_proxy = ${!open(commands)}
shell_tool = ${Boolean(commands)}
unified_exec = ${Boolean(commands)}
sleep_tool = ${lasting}
${[...CODEX_OFF, ...(commands === "asks" ? ["unified_exec_tty"] : []), ...(review || commands === "asks" ? ["view_image"] : [])].map((name) => `${name} = false`).join("\n")}

${tools ? `[mcp_servers.consens]
url = ${toml(tools.url)}
http_headers = { Authorization = ${toml(`Bearer ${tools.token}`)} }
tool_timeout_sec = ${TOOL_WAIT}
supports_parallel_tool_calls = true
default_tools_approval_mode = "approve"

${OWN_TOOLS.map((name) => `[mcp_servers.consens.tools.${name}]\noutput_token_limit = ${TOOL_TOKENS}\n`).join("\n")}
` : ""}[skills]
include_instructions = false

[tools.update_plan]
enabled = true

[tools.experimental_request_user_input]
enabled = false

[skills.bundled]
enabled = false

[agents]
enabled = false

[history]
persistence = "none"

[analytics]
enabled = false

[projects.${toml(workspace)}]
trust_level = "untrusted"
${open(commands) ? "" : profile({ tmp, reads: [...reads, ...(review || !commands ? [] : [...(CODEX_READS[platform] || []), ...programs])], review, platform, locked })}
[shell_environment_policy]
inherit = "core"
ignore_default_excludes = false
exclude = ["*TOKEN*", "*SECRET*", "*KEY*"${access === "own" || access === "read" ? ', "SSH_*"' : ""}]

[shell_environment_policy.set]
TMPDIR = ${toml(tmp)}
TMPPREFIX = ${toml(path.join(tmp, "zsh"))}
${access === "all" ? "" : `GIT_CONFIG_GLOBAL = ${toml(gitConfig || (process.platform === "win32" ? "NUL" : "/dev/null"))}\n${Object.entries(NO_PROMPT).map(([name, value]) => `${name} = ${toml(value)}\n`).join("")}`}${access === "own" || access === "read" ? "" : Object.entries(logins).map(([name, value]) => `${name} = ${toml(value)}\n`).join("")}${access !== "own" && access !== "read" && sshAgent ? `SSH_AUTH_SOCK = ${toml(sshAgent)}\n` : ""}`;
}

/** Node on a Mac ends at its start where it may not read the settings of the system's OpenSSL. */
const CODEX_READS = { darwin: ["/System/Library/OpenSSL", "/private/etc/ssl"] };

const profile = ({ tmp, reads, review, platform, locked }) => `
[permissions.consens]
extends = ":workspace"

[permissions.consens.filesystem]
":root" = "deny"
":minimal" = "read"
":tmpdir" = "deny"
":slash_tmp" = "deny"
${platform === "win32" ? "" : '"/var/tmp" = "deny"\n'}${toml(tmp)} = "${review ? "deny" : "write"}"
${reads.map((dir) => `${toml(dir)} = "read"\n`).join("")}
[permissions.consens.filesystem.":workspace_roots"]
"." = "${review ? "read" : "write"}"
${locked.map((name) => `${toml(name)} = "read"`).join("\n")}

[permissions.consens.network]
enabled = ${!review}
allow_local_binding = false
enable_socks5 = false

[permissions.consens.network.domains]
${COMMAND_HOSTS.map((host) => `${toml(host)} = "allow"`).join("\n")}
`;
