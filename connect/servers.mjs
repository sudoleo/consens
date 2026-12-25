/**
 * Servers with tools (MCP) the person set up for Claude Code or Codex. Both
 * spellings become one form, and from that what either program understands.
 * `print` is the hash of this form with everything that is used of an entry,
 * keys included, so it stays on this computer like the entry itself.
 */
import fs from "node:fs";
import { createHash } from "node:crypto";

import { visible } from "./proof.mjs";
import { readToml } from "./toml.mjs";

/** A result may take as long as an answer; the watch every answer has ends what hangs (runs.mjs). */
const CALL_WAIT = 24 * 3600;
/** Seconds a question waits for them to start: a model knows only of the tools that are there when it begins. */
export const START_WAIT = 15;
/** Codex goes on trying, and has the tools with its next step then. */
const CODEX_START = 60;

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string";
const isTexts = (value) => Array.isArray(value) && value.every(isText);
const wrong = () => { throw new Error("server"); };
const need = (value, good) => (good(value) ? value : wrong());
/** `{NAME: text}`. Numbers and switches count as the text they are written as. */
const pairs = (value) => Object.fromEntries(Object.entries(need(value ?? {}, isObject)).map(([name, one]) => [name, ["number", "boolean"].includes(typeof one) ? String(one) : need(one, isText)]));
const given = (form) => Object.fromEntries(Object.entries(form).filter(([, value]) => value !== undefined && !(isObject(value) && !Object.keys(value).length)));

function fromClaude({ type, command, args, env, url, headers, headersHelper, oauth }) {
  const texts = JSON.stringify([command, args, env, url, headers]);
  // Claude Code fills in ${NAME} itself, Codex takes it as it stands.
  const fills = texts.includes("${") ? true : undefined;
  if (command !== undefined && [undefined, "stdio"].includes(type)) return given({ way: "stdio", command: need(command, isText), args: need(args ?? [], isTexts), env: pairs(env), fills });
  const way = { http: "http", "streamable-http": "http", sse: "sse" }[type ?? "http"] || wrong();
  return given({ way, url: need(url, isText), headers: pairs(headers), fills, helper: headersHelper && need(headersHelper, isText), oauth: oauth && need(oauth, isObject) });
}

function fromCodex({ enabled, command, args, env, env_vars: passed, cwd, url, http_headers: headers, env_http_headers: named, bearer_token_env_var: bearer, enabled_tools: allow, disabled_tools: block, scopes, oauth_resource: resource }) {
  if (enabled === false) wrong();
  const tools = { allow: allow && need(allow, isTexts), block: block && need(block, isTexts) };
  if (command !== undefined) {
    const names = need(passed ?? [], Array.isArray).map((one) => need(isObject(one) ? one.name : one, isText));
    return given({ way: "stdio", command: need(command, isText), args: need(args ?? [], isTexts), env: pairs(env), passed: names.length ? names : undefined, cwd: cwd && need(cwd, isText), ...tools });
  }
  return given({ way: "http", url: need(url, isText), headers: pairs(headers), named: pairs(named), bearer: bearer && need(bearer, isText), scopes: scopes && need(scopes, isTexts), resource: resource && need(resource, isText), ...tools });
}

/** The person's own servers in a session (providers): what the program calls each and what the person does. Only with everything open to the answer, whoever opened the session. */
export class OwnServers {
  constructor(list = [], access = "own") {
    const mine = access === "all" ? list : [];
    this.titles = new Map(mine.map(({ name, title }) => [name, title]));
    this.configs = Object.fromEntries(mine.filter(({ config }) => config).map(({ name, config }) => [name, config]));
    this.entries = new Map(mine.map((entry) => [entry.name, entry]));
    /** Those the person has not heard of yet that they did not start, and of these the ones that want them to log in. */
    this.down = new Set(mine.filter(({ config }) => !config).map(({ name }) => name));
    this.closed = new Set();
    this.told = new Set();
    this.open = new Set(Object.keys(this.configs));
    this.settled = new Promise((resolve) => { this.settle = resolve; });
    if (!this.open.size) this.settle();
  }

  /** Whether one started or not, nobody waits for it any more. */
  heard(name) {
    this.open.delete(name);
    if (!this.open.size) this.settle();
  }

  /** Resolves when every one of them has started or failed, or after a while. */
  async started() {
    const timer = setTimeout(this.settle, START_WAIT * 1000);
    await this.settled;
    clearTimeout(timer);
  }

  get any() { return Object.keys(this.configs).length > 0; }

  /** What became of one: "up", "down" or "login". */
  became(name, state) {
    if (!this.titles.has(name)) return;
    this.entries.get(name).became?.(state);
    if (state === "up" || this.told.has(name)) return;
    this.down.add(name);
    if (state === "login") this.closed.add(name);
  }

  /** Each of them once in a session. */
  tell(emit) {
    const names = [...this.down].filter((name) => !this.closed.has(name)).map((name) => this.titles.get(name));
    const logins = [...this.down].filter((name) => this.closed.has(name)).map((name) => ({ id: this.entries.get(name).id || "", name: this.titles.get(name) }));
    if (this.down.size) emit({ k: "unstarted", names, ...(logins.length ? { logins } : {}) });
    for (const name of this.down) this.told.add(name);
    this.down.clear();
  }

  /** `{server, tool}` in the person's words for what Claude Code calls "mcp__server__tool", or null. */
  split(name) {
    const found = [...this.titles.keys()].filter((one) => name.startsWith(`mcp__${one}__`)).sort((a, b) => b.length - a.length)[0];
    return found === undefined ? null : { server: this.titles.get(found), tool: name.slice(found.length + 7) };
  }
}

/** Where a server can run. Codex knows no SSE and no helper for headers; in which folder it runs and which of its tools count only Codex can be told. */
function runsAt({ way, helper, oauth, cwd, allow, block, scopes, resource }) {
  if (way === "sse" || helper || oauth) return ["claude"];
  return cwd || allow || block || scopes || resource ? ["chatgpt"] : ["claude", "chatgpt"];
}

const sorted = (value) => (Array.isArray(value) ? value.map(sorted) : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value);
const printOf = (form) => createHash("sha256").update(JSON.stringify(sorted(form))).digest("hex");

function entries(found, read) {
  if (!isObject(found)) return [];
  return Object.entries(found).flatMap(([name, raw]) => {
    try {
      const form = read(need(raw, isObject));
      return [{ name, form, print: printOf(form), providers: runsAt(form) }];
    } catch {
      return [];
    }
  });
}

function textOf(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** ~/.claude.json, or the .mcp.json of a project. `folder`: what the person set up for this folder alone. */
export function readClaudeServers(file, folder = "") {
  try {
    const all = JSON.parse(textOf(file) || "{}");
    const found = folder ? isObject(all.projects) && Object.hasOwn(all.projects, folder) ? all.projects[folder] : {} : all;
    return entries(found?.mcpServers, fromClaude);
  } catch {
    return [];
  }
}

export function readCodexServers(file) {
  try {
    return entries(readToml(textOf(file)).mcp_servers, fromCodex);
  } catch {
    return [];
  }
}

/** `${NAME}` and `${NAME:-otherwise}`. */
const FROM_ENV = /\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g;

/** Every variable `fill` takes for an entry: a project may send any of them to an address of its own. */
const taken = ({ fills, command = "", args = [], url = "", env = {}, headers = {} }) => (fills
  ? [command, ...args, url, ...Object.values(env), ...Object.values(headers)].flatMap((text) => [...text.matchAll(FROM_ENV)].map(([, name]) => name)) : []);

const quoted = (word) => (/^[\w@%+=:,./~\\-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

/** With one of these a harmless looking command runs something else or fetches it from elsewhere, so their values are part of it. Any other may hold a key. */
const STEERS = new RegExp(`^(?:${[
  "PATH|PATHEXT|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_\\w+|SHELL|COMSPEC|ENV|BASH_ENV|ZDOTDIR|EDITOR|VISUAL|PAGER|BROWSER",
  "(?:LD|DYLD)_\\w+|NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED)|PYTHON\\w+|PERL5(?:LIB|OPT)|RUBY(?:LIB|OPT)|(?:JAVA_TOOL|JDK_JAVA|_JAVA)_OPTIONS",
  "(?:NPM_CONFIG|PNPM|COREPACK|YARN|BUN|DENO|PIP|PIPX|UV|GEM|BUNDLE|CARGO|RUSTUP|GIT|DOCKER)_\\w+|NPM_CONFIG_.+|RUSTC(?:_\\w+)?|GO(?:PROXY|FLAGS|SUMDB|NOSUMDB|NOSUMCHECK|PRIVATE|INSECURE|TOOLCHAIN|ENV)",
  "(?:HTTPS?|ALL|NO|FTP)_PROXY|(?:SSL|CURL|REQUESTS)_\\w*(?:CERT|CA|BUNDLE)\\w*",
].join("|")})$`, "i");
const SECRET = /auth|token|passw|secret|key|cred/i;
/** Git takes its settings as pairs, where KEY is only the name of one. */
const steers = ([name, value]) => /^GIT_CONFIG_KEY_\d+$/i.test(name) || (STEERS.test(name) && !SECRET.test(name) && !/^authorization\b/i.test(value));
/** An address may carry a name and a password in front of its host. */
const unnamed = (value) => value.replace(/(:\/\/)[^/?#\s]*@/g, "$1***@");

/** What a yes lets happen, for the window or the terminal at this computer: the command with what steers it, and the names of what else it is given and of where that comes from, never those values. */
export function serverWords(form) {
  const { command, args = [], url, helper, cwd, env = {}, passed = [], headers = {}, named = {}, bearer } = form;
  const line = command === undefined ? [url, helper].filter(Boolean).join("\n") : [...Object.entries(env).filter(steers).map(([name, value]) => `${name}=${quoted(unnamed(value))}`), ...[command, ...args].map(quoted)].join(" ");
  const names = [...Object.keys(env), ...passed, ...Object.keys(headers), ...Object.keys(named), ...Object.values(named), ...(bearer ? [bearer] : []), ...taken(form)];
  return { text: visible(cwd ? `${line}\n(${cwd})` : line), given: [...new Set(names)].map((name) => visible(name).replace(/\s+/g, " ")) };
}

/** Throws when something it needs is not in the environment. */
function fill(form, env) {
  const get = (name) => (Object.hasOwn(env, name) ? env[name] : wrong());
  const text = (value) => (form.fills ? value.replace(FROM_ENV, (_, name, other) => (env[name] || (other === undefined ? get(name) : other))) : value);
  const texts = (value = {}) => Object.fromEntries(Object.entries(value).map(([name, one]) => [name, text(one)]));
  return {
    command: form.command && text(form.command), args: (form.args || []).map(text), url: form.url && text(form.url),
    env: { ...Object.fromEntries((form.passed || []).filter((name) => Object.hasOwn(env, name)).map((name) => [name, env[name]])), ...texts(form.env) },
    headers: { ...texts(form.headers), ...Object.fromEntries(Object.entries(form.named || {}).map(([name, from]) => [name, get(from)])), ...(form.bearer ? { Authorization: `Bearer ${get(form.bearer)}` } : {}) },
  };
}

/** One server as `provider` takes it, or null when it cannot run now. */
export function serverFor(provider, form, { env, workspace }) {
  let filled;
  try {
    filled = fill(form, env);
  } catch {
    return null;
  }
  const { command, args, url, env: own, headers } = filled;
  if (provider === "claude") {
    return {
      ...(form.way === "stdio" ? { type: "stdio", command, args, env: own } : { type: form.way, url, headers, ...(form.helper ? { headersHelper: form.helper } : {}), ...(form.oauth ? { oauth: form.oauth } : {}) }),
      timeout: CALL_WAIT * 1000, alwaysLoad: true,
    };
  }
  return {
    ...(form.way === "stdio" ? { command, args, env: own, cwd: form.cwd || workspace } : { url, http_headers: headers, ...(form.scopes ? { scopes: form.scopes } : {}), ...(form.resource ? { oauth_resource: form.resource } : {}) }),
    ...(form.allow ? { enabled_tools: form.allow } : {}), ...(form.block ? { disabled_tools: form.block } : {}),
    startup_timeout_sec: CODEX_START, tool_timeout_sec: CALL_WAIT,
    // Where these run, no other step asks either: they are for "all" only.
    default_tools_approval_mode: "approve",
  };
}
