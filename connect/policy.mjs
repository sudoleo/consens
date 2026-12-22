/**
 * What an answer may touch on this computer. Only this file decides that:
 * nothing in here takes a value from the server except a model name and an
 * effort, and both are checked against a fixed shape.
 */
import os from "node:os";
import path from "node:path";

const MODEL = /^[a-z0-9][a-z0-9._-]{0,63}(\[1m\])?$/i;
const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

export const validModel = (value) => typeof value === "string" && MODEL.test(value);
export const validEffort = (value) => EFFORTS.has(value);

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
  "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY",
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

/** `//path` is Claude Code's spelling of an absolute path in Read and Edit rules, and `//c/path` the one with a drive. Any other matches nothing. */
export const rulePath = (dir, platform = process.platform) => (platform === "win32"
  ? `/${dir.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)}` : `/${dir}`);

/** Files that would steer a later run if a web page talked the model into writing them. */
export const STEERING_FILES = [
  "CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.override.md", ".mcp.json", ".claude", ".codex", ".agents",
];

export function claudeSettings({ workspace, tmp, home = os.homedir(), commands }) {
  const rule = rulePath(workspace);
  return {
    permissions: {
      defaultMode: "dontAsk",
      disableBypassPermissionsMode: "disable",
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      allow: [`Read(${rule}/**)`, `Edit(${rule}/**)`, ...(commands ? ["Bash"] : []), "WebSearch", "WebFetch"],
      deny: PRIVATE_HOSTS.map((host) => `WebFetch(domain:${host})`),
    },
    sandbox: {
      enabled: commands,
      failIfUnavailable: commands,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      excludedCommands: [],
      filesystem: {
        denyRead: [home, "/tmp", "/private/tmp", "/private/var/folders", "/var/tmp", "/private/var/tmp"],
        allowRead: [workspace, tmp],
        allowWrite: [tmp],
        denyWrite: STEERING_FILES.map((name) => path.join(workspace, name)),
      },
      network: {
        allowedDomains: COMMAND_HOSTS.map((host) => `${host}:443`),
        strictAllowlist: true,
        allowLocalBinding: false,
        allowAllUnixSockets: false,
      },
      credentials: { preset: "standard" },
    },
    claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md", "**/.claude/**"],
    autoMemoryEnabled: false,
    disableAllHooks: true,
  };
}

export function claudeArgs({ settingsFile, promptFile, model, effort, session, commands, pages = true }) {
  const tools = ["Read", "Write", "Edit", ...(commands ? ["Bash"] : []), "WebSearch", ...(pages ? ["WebFetch"] : [])];
  return [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--include-partial-messages", "--replay-user-messages",
    "--restricted", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-chrome",
    "--permission-mode", "dontAsk", "--permission-prompts", "none",
    "--tools", tools.join(","),
    "--settings", settingsFile,
    ...(promptFile ? ["--append-system-prompt-file", promptFile] : []),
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
export function claudeReviewSettings() {
  return {
    permissions: {
      defaultMode: "dontAsk", disableBypassPermissionsMode: "disable",
      blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true,
      allow: ["WebSearch"], deny: ["Read", "Edit", "Write", "Bash", "WebFetch"],
    },
    claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md", "**/.claude/**"],
    autoMemoryEnabled: false,
    disableAllHooks: true,
  };
}

export const claudeReviewArgs = ({ settingsFile, promptFile, model, effort }) => [
  "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--replay-user-messages",
  "--restricted", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-chrome", "--no-session-persistence",
  "--permission-mode", "dontAsk", "--permission-prompts", "none",
  "--tools", "WebSearch",
  "--settings", settingsFile,
  "--system-prompt-file", promptFile,
  "--model", model,
  ...(effort ? ["--effort", effort] : []),
];

/**
 * Where the provider's own sandbox was measured to keep commands away from the
 * user's secrets. Codex on macOS keeps them out of files, network and keychain,
 * but lets a command read the environment of the user's other programs
 * (sysctl KERN_PROCARGS2), and people keep keys there. Claude Code has no
 * sandbox on native Windows, Codex' one there is unmeasured. Only the person
 * at this computer can decide otherwise (`consens-connect commands on`).
 */
export function commandsByDefault(provider, platform = process.platform) {
  if (platform === "win32") return false;
  return provider === "claude" || platform !== "darwin";
}

const toml = (value) => JSON.stringify(value);

const CODEX_OFF = [
  "apps", "plugins", "remote_plugin", "plugin_sharing", "hooks", "memories", "goals",
  "browser_use", "browser_use_external", "browser_use_full_cdp_access", "in_app_browser", "computer_use",
  "image_generation", "shell_snapshot", "skill_mcp_dependency_install", "tool_suggest", "daemon_auto_start",
  "daemon_updates", "external_agent_memory_import", "workspace_dependencies",
];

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
 *
 * `review`: for reading over an answer. Nothing can be written, no picture
 * opened, and the search reads OpenAI's own copy of the web: with "live" the
 * model may open any address, and an address can carry the chat away.
 */
export function codexConfig({ workspace, tmp, tokenCommand, commands, review = false, baseUrl = "https://api.openai.com/v1", platform = process.platform }) {
  return `# Written by consens-connect before every start. Changes are overwritten.
model_provider = "openai_chatgpt_plan"
default_permissions = "consens"
approval_policy = "never"
web_search = "${review ? "cached" : "live"}"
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
network_proxy = true
shell_tool = ${commands}
unified_exec = ${commands}
${[...CODEX_OFF, ...(review ? ["view_image"] : [])].map((name) => `${name} = false`).join("\n")}

[skills]
include_instructions = false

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

[permissions.consens]
extends = ":workspace"

[permissions.consens.filesystem]
":root" = "deny"
":minimal" = "read"
":tmpdir" = "deny"
":slash_tmp" = "deny"
${platform === "win32" ? "" : '"/var/tmp" = "deny"\n'}${toml(tmp)} = "${review ? "deny" : "write"}"

[permissions.consens.filesystem.":workspace_roots"]
"." = "${review ? "read" : "write"}"
${STEERING_FILES.map((name) => `${toml(name)} = "read"`).join("\n")}

[permissions.consens.network]
enabled = ${!review}
allow_local_binding = false
enable_socks5 = false

[permissions.consens.network.domains]
${COMMAND_HOSTS.map((host) => `${toml(host)} = "allow"`).join("\n")}

[shell_environment_policy]
inherit = "core"
ignore_default_excludes = false
exclude = ["*TOKEN*", "*SECRET*", "*KEY*", "SSH_*"]

[shell_environment_policy.set]
TMPDIR = ${toml(tmp)}
TMPPREFIX = ${toml(path.join(tmp, "zsh"))}
GIT_CONFIG_GLOBAL = ${toml(process.platform === "win32" ? "NUL" : "/dev/null")}
`;
}
