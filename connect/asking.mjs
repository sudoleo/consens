/**
 * Between a provider program that asks and the person: what goes without a
 * question, what is put before them (holds.mjs), and what is refused. Whatever
 * is not named here is refused, also what a newer provider program may think of.
 *
 * `hold(request, withdrawn)` resolves to `{action, text?, picked?, reason?}`. `there()`
 * says whether the chat may still work in its folder and that is still the same
 * one. It is asked last, right before every yes.
 */
import fs from "node:fs";
import path from "node:path";

import { keptBack, lies, plainName, realFolder, wayUp } from "./places.mjs";
import { GIT_FILES, STEERING_FILES } from "./policy.mjs";
import { readsOnly, script } from "./quiet.mjs";
import { say } from "./text.mjs";
import { takeResult } from "./workspace.mjs";

const NOT_HERE = "This is not available here. Go on without it.";
const INSIDE = "Write only in your working folder and stay in the sandbox. If you coordinate the project, use start_chat for changes.";
const NO_ANSWER = "The person did not answer. Do what is possible without it and say what is left.";

// Only a fixed reason travels to the page. A rejection must not inject
// a new user message into a provider that accepts only a yes or a no.
function blocked(emit, reason) {
  emit?.({ k: "blocked", reason });
  return say("block." + reason, "en");
}

function commandBlock(commands) {
  return !commands ? "off" : commands === "contained" ? "sandbox" : "command";
}

/** What the model reads after anything but a yes. */
function refusal({ action, text, reason }, emit) {
  if (reason) return blocked(emit, reason);
  if (text) return `Not allowed. The person says: ${text}`;
  return action === "deny" ? "The person did not allow this. Respect their decision and continue with permitted steps only." : NO_ANSWER;
}

/** One question after the other: a page shows one card at a time. Returns the answer in words, "" for none. */
async function word(hold, { question, options, multiple }, withdrawn) {
  const said = await hold({ question, options, multiple }, withdrawn);
  if (said.action === "steer") return said.text;
  return said.action === "choose" ? said.picked.map((index) => options[index].label).join(", ") : "";
}

const optionsOf = (given) => (Array.isArray(given) ? given : []).slice(0, 10)
  .map((option) => (typeof option === "string" ? { label: option, description: "" } : { label: String(option?.label || ""), description: String(option?.description || "") }))
  .filter(({ label }) => label);

/** Claude Code's tools for writing a file. */
const WRITING = new Set(["Edit", "Write"]);

/** An address can carry away what the AI has read, so where that are the person's files they are asked about each new host. */
function pageHost(address) {
  if (typeof address !== "string" || !URL.canParse(address)) return null;
  const { protocol, host, username, password } = new URL(address);
  return ["http:", "https:"].includes(protocol) && host && !username && !password ? { host, page: true } : null;
}

function readable(file, roots) {
  if (typeof file !== "string" || !path.isAbsolute(file) || file.split(path.sep).includes("..")) return false;
  try {
    const real = fs.realpathSync.native(file);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) return false;
    return roots.some(root => {
      const base = realFolder(root);
      if (!base || !wayUp(base, real)) return false;
      const name = path.relative(base, real);
      return !keptBack(name) && path.resolve(root, name) === path.resolve(file);
    });
  } catch {
    return false;
  }
}

/** Claude Code's `can_use_tool`. */
export async function claudePermission({ tool_name: tool, input = {} }, { access, commands, folder = "", reads = [], checkRead = true, there, hold, withdrawn, emit }) {
  const no = (message) => ({ behavior: "deny", message });
  const yes = (updatedInput = input) => (there() ? { behavior: "allow", updatedInput } : no(NOT_HERE));
  if (tool === "AskUserQuestion") {
    const answers = {};
    for (const { question, options, multiSelect } of (Array.isArray(input.questions) ? input.questions : []).slice(0, 4)) {
      const answer = await word(hold, { question: String(question || ""), options: optionsOf(options), multiple: multiSelect === true }, withdrawn);
      // Whoever does not answer the first one is not there for the second either.
      if (!answer) break;
      answers[question] = answer;
    }
    return Object.keys(answers).length ? yes({ ...input, answers }) : no(NO_ANSWER);
  }
  if (tool === "Read" && access !== "all" && checkRead) {
    return readable(input.file_path, access === "read" ? [folder] : [folder, ...reads]) ? yes() : no(NOT_HERE);
  }
  if (access === "read") return no(blocked(emit, "read"));
  if (access === "all") return yes();
  if (WRITING.has(tool) && access === "folder") {
    const reason = writeBlock(folder, [input.file_path]);
    // The project chat has its changes made by tasks, which is nothing to tell the person.
    if (reason && commands === "confined" && (await hold({ inside: true }, withdrawn)).reason === "project") return no(INSIDE);
    return reason ? no(blocked(emit, reason)) : yes();
  }
  // In this mode the provider enforces the sandbox even after a permission callback.
  if (tool === "Bash" && commands === "confined") {
    if (access === "folder" && typeof input.command === "string" && !input.dangerouslyDisableSandbox) return yes();
    return no(`${refusal(await hold({ command: String(input.command), inside: true }, withdrawn), emit)} ${INSIDE}`);
  }
  let request = null;
  if (tool === "Bash" && typeof input.command === "string" && (commands === "asks" || (access === "folder" && commands))) request = { command: input.command, why: input.description, folder: "" };
  if (tool === "SandboxNetworkAccess" && access === "folder" && typeof input.host === "string") request = { host: input.host };
  if (tool === "WebFetch" && access === "folder") request = pageHost(input.url);
  if (!request) return no(tool === "Bash" ? blocked(emit, commandBlock(commands)) : NOT_HERE);
  const said = await hold(request, withdrawn);
  return said.action === "continue" ? yes() : no(refusal(said, emit));
}

/**
 * What `agy acp` asks before a step, as the protocol's own answer: which of the
 * offered options, or null where none fits. It never takes one that would hold
 * for more than this step. `own`: a tool of this program, which checks for itself.
 */
export async function geminiPermission({ kind, input, cwd, title, files, own, options }, { folder, access, commands, there, hold, withdrawn, tell, emit }) {
  const option = (wanted) => (Array.isArray(options) ? options : []).find((one) => one?.kind === wanted && typeof one.optionId === "string")?.optionId;
  const answer = (yes) => {
    const allowed = yes && there() && option("allow_once"), optionId = allowed || option("reject_once");
    return optionId ? { yes: Boolean(allowed), optionId } : null;
  };
  if (access === "read") {
    blocked(emit, "read");
    return answer(false);
  }
  if (access === "all" || own) return answer(true);
  // Where a file is moved to does not have to stand in the question.
  if (["edit", "delete"].includes(kind)) {
    const reason = writeBlock(folder, files);
    if (reason) blocked(emit, reason);
    return answer(!reason);
  }
  let request = null;
  // Shown is what will run, so without the words of the command there is nothing to say yes to.
  if (kind === "execute" && commands === "asks" && typeof input.CommandLine === "string" && input.CommandLine) request = { command: input.CommandLine, why: String(input.toolSummary || title || ""), ...placeOf(realFolder(folder) || folder, cwd) };
  if (kind === "fetch") request = pageHost(input.Url || input.url);
  if (!request) {
    if (kind === "execute") blocked(emit, commandBlock(commands));
    return answer(false);
  }
  const said = await hold(request, withdrawn);
  if (said.reason) blocked(emit, said.reason);
  else if (said.action !== "continue" && said.text) tell(refusal(said));
  return answer(said.action === "continue");
}

const MOST_FIELDS = 4;

/** `agy` puts a field for words of the person's own beside each of its questions. */
const OTHER = "_other";

/** The fields of a form that can be answered here, each with its fixed answers, or null when one of them wants anything else. `other` takes an answer in the person's own words. */
function fieldsOf(form) {
  const given = form?.properties || {}, required = Array.isArray(form?.required) ? form.required : [];
  const besides = (name) => name.endsWith(OTHER) && name.slice(0, -OTHER.length) in given && given[name]?.type === "string" && !required.includes(name);
  const fields = Object.entries(given).filter(([name]) => !besides(name)).map(([name, field]) => {
    const multiple = field?.type === "array", offered = multiple ? field.items : field;
    const choices = [offered?.oneOf, offered?.anyOf, Array.isArray(offered?.enum) && offered.enum.map((value) => ({ const: value }))].find(Array.isArray) || [];
    return { name, other: besides(name + OTHER) ? name + OTHER : "", multiple, question: field?.description || field?.title, choices: choices.filter((one) => typeof one?.const === "string").slice(0, 10) };
  });
  const answerable = fields.length > 0 && fields.length <= MOST_FIELDS && fields.every(({ choices }) => choices.length) && required.every((name) => fields.some((field) => field.name === name));
  return answerable ? fields : null;
}

/** A question of `agy`'s with fixed answers, which comes as a form. One that cannot be answered as a whole asks nobody anything. */
export async function geminiQuestion({ message, requestedSchema: form }, { hold, withdrawn, tell }) {
  const content = {};
  for (const { name, other, multiple, question, choices } of fieldsOf(form) || []) {
    const said = await hold({ question: String(question || message || ""), options: choices.map((one) => ({ label: String(one.title || one.const), description: String(one.description || "") })), multiple }, withdrawn);
    if (said.action === "steer" && said.text && other) {
      content[other] = said.text;
      continue;
    }
    if (said.action !== "choose") {
      if (said.text) tell(`The person's answer: ${said.text}`);
      return { action: "decline" };
    }
    const picked = said.picked.map((index) => choices[index].const);
    content[name] = multiple ? picked : picked[0];
  }
  return Object.keys(content).length ? { action: "accept", content } : { action: "decline" };
}

/** The tool Codex gets for a question of its own; its built-in one is not finished. */
export const ASK_USER = {
  name: "ask_user",
  description: "Ask the person one question and wait for the answer. Only when the answer changes what you do and you cannot find it out yourself. Give two to four short options where that fits; the person can always answer in their own words.",
  inputSchema: {
    type: "object", required: ["question", "options"], additionalProperties: false,
    properties: {
      question: { type: "string" }, multiple: { type: "boolean", description: "Whether more than one option may be chosen" },
      options: { type: "array", maxItems: 4, items: { type: "object", required: ["label"], additionalProperties: false, properties: { label: { type: "string" }, description: { type: "string" } } } },
    },
  },
};

/** Codex normally uses the shell for this. A read-only helper has no shell, even with approval. */
export const READ_FILE = {
  name: "read_file",
  description: "Read a UTF-8 text file in the working folder (up to 5 MB). For a long file, pass the next character offset returned at the end.",
  inputSchema: {
    type: "object", required: ["path"], additionalProperties: false,
    properties: { path: { type: "string", description: "Relative file path" }, offset: { type: "integer", minimum: 0 } },
  },
};

function readFile(folder, { path: name, offset = 0 }) {
  const file = typeof name === "string" && path.normalize(name);
  const result = (text, success) => ({ contentItems: [{ type: "inputText", text }], success });
  if (file && keptBack(file)) return result("consens protects this path because it may contain credentials or settings. Review an allowed project file instead.", false);
  const valid = file && !file.includes(":") && Number.isSafeInteger(offset) && offset >= 0;
  const bytes = valid && takeResult(folder, file);
  if (!Buffer.isBuffer(bytes) || bytes.includes(0)) return result("Cannot read this text file.", false);
  const content = bytes.toString("utf8");
  let end = offset + 32_000;
  if (/[\uD800-\uDBFF]/.test(content.charAt(end - 1))) end -= 1;
  return result(content.slice(offset, end).toWellFormed() + (end < content.length ? `\n[Next offset: ${end}]` : ""), true);
}

const LOCKED = new Set([...STEERING_FILES, ...GIT_FILES].map(plainName));

/** Whether a part of a path names something locked. Windows knows a file by more names than its own: a short one, one with dots or spaces behind it, one with a stream. None of them is needed to write a file. */
export function lockedName(part, platform = process.platform) {
  return LOCKED.has(plainName(part)) || (platform === "win32" && /~\d|:|[. ]$/.test(part));
}

const lstat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

/** Whether git would take a folder for a repository, whatever it is called. */
const repository = (folder) => ["HEAD", "objects"].every((name) => lstat(path.join(folder, name)));

/** The file lies in the folder, and nothing on the way to it steers later answers or git. */
function harmless(folder, file) {
  if (path.relative(folder, file).split(path.sep).some((part) => lockedName(part))) return false;
  // Without a HEAD no folder is a repository, and this is the only way to get one.
  if (plainName(path.basename(file)) === "head") return false;
  const way = wayUp(folder, file);
  return Boolean(way) && !way.some(repository);
}

/** Where a file really lies or would lie, with every link on the way resolved. */
export function real(file) {
  const rest = [];
  let there = file;
  for (; !lstat(there); there = path.dirname(there)) {
    // On Windows a whole drive can be missing, and nothing lies above it.
    if (path.dirname(there) === there) throw new Error("nowhere");
    rest.unshift(path.basename(there));
  }
  return path.join(fs.realpathSync.native(there), ...rest);
}

/** Whether a file of the folder may be written: it really lies in there, and neither the name given nor the real one is locked. One with a second name may be a file elsewhere just as well. */
export function mayWrite(given, file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || path.normalize(file) !== file) return false;
  const folder = realFolder(given);
  if (!folder) return false;
  try {
    const there = lstat(file);
    if (there && !(there.isFile() && there.nlink === 1)) return false;
    return harmless(path.relative(given, file).startsWith("..") ? folder : given, file) && harmless(folder, real(file));
  } catch {
    return false;
  }
}

/** An edit can move a file. Both names must pass the same check. */
function writeBlock(folder, files) {
  if (!files.length) return "file";
  for (const file of files) {
    if (mayWrite(folder, file)) continue;
    if (typeof folder !== "string" || typeof file !== "string" || !path.isAbsolute(file)) return "file";
    const parts = path.relative(folder, file).split(path.sep).map(plainName);
    if (parts.some((part, i) => part === ".claude" && parts[i + 1] === "worktrees")) return "worktree";
    if (parts.some(part => LOCKED.has(part)) || parts.at(-1) === "head") return "guarded";
    return "file";
  }
  return "";
}

/** Relative in the folder, the whole path outside: the page gets only the first. */
function placeOf(folder, cwd) {
  const inside = path.relative(folder, cwd);
  return lies(folder, cwd) && !path.isAbsolute(inside) && inside.split(path.sep)[0] !== ".." ? { folder: inside } : { folder: cwd, outside: true };
}

/**
 * What `codex app-server` asks, answered with its own result, or null for what
 * it must not get. `patches` are the files of each change as it announced them
 * before; the question itself names none. `tell` says something to the model
 * where a no has no room for words.
 */
export async function codexRequest(method, params, { folder, reads = [], project = "", access, commands, patches, there, hold, withdrawn, tell, emit }) {
  if (method === "item/tool/call") {
    if (params.tool === READ_FILE.name && there()) {
      if (access === "read") return readFile(folder, params.arguments || {});
      if (project && !commands && access === "folder" && reads.includes(project)) return readFile(project, params.arguments || {});
    }
    if (params.tool !== ASK_USER.name) return null;
    const { question, options, multiple } = params.arguments || {};
    const answer = question ? await word(hold, { question: String(question), options: optionsOf(options), multiple: multiple === true }, withdrawn) : "";
    return { contentItems: [{ type: "inputText", text: answer ? `The person's answer: ${answer}` : NO_ANSWER }], success: Boolean(answer) };
  }
  const answer = (yes) => ({ decision: yes && there() ? "accept" : "decline" });
  if (access === "read") {
    blocked(emit, "read");
    return answer(false);
  }
  if (method === "item/fileChange/requestApproval") {
    if (commands === "free") return answer(true);
    const files = (patches.get(params.itemId) || []).flatMap(({ path: file, kind }) => [file, ...(kind?.move_path ? [kind.move_path] : [])]);
    const reason = commands === "asks" && !params.grantRoot ? writeBlock(folder, files) : "file";
    if (reason) blocked(emit, reason);
    return answer(!reason);
  }
  if (method !== "item/commandExecution/requestApproval") return null;
  if (commands === "free") return answer(true);
  const { command, cwd, reason, networkApprovalContext: network, additionalPermissions: more } = params;
  if (commands !== "asks" || typeof command !== "string" || !command || typeof cwd !== "string" || network || more) {
    blocked(emit, commandBlock(commands));
    return answer(false);
  }
  if (readsOnly(command, { folder, also: reads, cwd })) return answer(true);
  const said = await hold({ command: script(command) || command, why: reason || "", ...placeOf(folder, cwd) }, withdrawn);
  if (said.reason) blocked(emit, said.reason);
  else if (said.action !== "continue" && said.text) tell(refusal(said));
  return answer(said.action === "continue");
}
