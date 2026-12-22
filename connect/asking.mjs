/**
 * Between a provider program that asks and the person: what goes without a
 * question, what is put before them (holds.mjs), and what is refused. Whatever
 * is not named here is refused, also what a newer provider program may think of.
 *
 * `hold(request, withdrawn)` resolves to `{action, text, picked}`.
 */
import fs from "node:fs";
import path from "node:path";

import { realFolder, within } from "./places.mjs";
import { GIT_FILES, STEERING_FILES } from "./policy.mjs";
import { inside, readsOnly, script } from "./quiet.mjs";

const NOT_HERE = "This is not available here. Go on without it.";
const NO_ANSWER = "The person did not answer. Do what is possible without it and say what is left.";

/** What the model reads after anything but a yes. */
function refusal({ action, text }) {
  if (text) return `Not allowed. The person says: ${text}`;
  return action === "deny" ? "The person did not allow this. Do not try to get around it." : NO_ANSWER;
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

/** Claude Code's `can_use_tool`. */
export async function claudePermission({ tool_name: tool, input = {} }, { access, commands, hold, withdrawn }) {
  const yes = (updatedInput = input) => ({ behavior: "allow", updatedInput });
  const no = (message) => ({ behavior: "deny", message });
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
  if (access === "all") return yes();
  let request = null;
  if (tool === "Bash" && typeof input.command === "string" && (commands === "asks" || (access === "folder" && commands))) request = { command: input.command, why: input.description, folder: "" };
  if (tool === "SandboxNetworkAccess" && access === "folder" && typeof input.host === "string") request = { host: input.host };
  if (!request) return no(NOT_HERE);
  const said = await hold(request, withdrawn);
  return said.action === "continue" ? yes() : no(refusal(said));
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

const LOCKED = new Set([...STEERING_FILES, ...GIT_FILES].map((name) => name.toLowerCase()));

/** Whether a part of a path names something locked. Windows knows a file by more names than its own: a short one, one with dots or spaces behind it, one with a stream. None of them is needed to write a file. */
export function lockedName(part, platform = process.platform) {
  return LOCKED.has(part.toLowerCase()) || (platform === "win32" && /~\d|:|[. ]$/.test(part));
}

/** Whether git would take a folder for a repository, whatever it is called. */
const repository = (folder) => ["HEAD", "objects"].every((name) => fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false }));

/** Whether a file of the folder may be written: it really lies in there, and nothing that steers later answers or git. */
export function mayWrite(given, file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || path.normalize(file) !== file) return false;
  const folder = [given, realFolder(given)].find((name) => name && within(name, file));
  if (!folder || path.relative(folder, file).split(path.sep).some((part) => lockedName(part))) return false;
  // Without a HEAD no folder is a repository, and this is the only way to get one.
  if (path.basename(file).toLowerCase() === "head") return false;
  for (let above = path.dirname(file); within(folder, above); above = path.dirname(above)) if (repository(above)) return false;
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  let parent = path.dirname(file);
  while (!fs.lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  return inside(folder, parent);
}

/** Relative in the folder, the whole path outside: the page gets only the first. */
const placeOf = (folder, cwd) => (within(folder, cwd) ? { folder: path.relative(folder, cwd) } : { folder: cwd, outside: true });

/**
 * What `codex app-server` asks, answered with its own result, or null for what
 * it must not get. `patches` are the files of each change as it announced them
 * before; the question itself names none. `tell` says something to the model
 * where a no has no room for words.
 */
export async function codexRequest(method, params, { folder, commands, patches, hold, withdrawn, tell }) {
  if (method === "item/tool/call") {
    if (params.tool !== ASK_USER.name) return null;
    const { question, options, multiple } = params.arguments || {};
    const answer = question ? await word(hold, { question: String(question), options: optionsOf(options), multiple: multiple === true }, withdrawn) : "";
    return { contentItems: [{ type: "inputText", text: answer ? `The person's answer: ${answer}` : NO_ANSWER }], success: Boolean(answer) };
  }
  const answer = (yes) => ({ decision: yes ? "accept" : "decline" });
  if (method === "item/fileChange/requestApproval") {
    if (commands === "free") return answer(true);
    const files = (patches.get(params.itemId) || []).flatMap(({ path: file, kind }) => [file, ...(kind?.move_path ? [kind.move_path] : [])]);
    return answer(commands === "asks" && files.length > 0 && !params.grantRoot && files.every((file) => mayWrite(folder, file)));
  }
  if (method !== "item/commandExecution/requestApproval") return null;
  if (commands === "free") return answer(true);
  const { command, cwd, reason, networkApprovalContext: network, additionalPermissions: more } = params;
  if (commands !== "asks" || typeof command !== "string" || !command || typeof cwd !== "string" || network || more) return answer(false);
  if (readsOnly(command, { folder, cwd })) return answer(true);
  const said = await hold({ command: script(command) || command, why: reason || "", ...placeOf(folder, cwd) }, withdrawn);
  if (said.action !== "continue" && said.text) tell(refusal(said));
  return answer(said.action === "continue");
}
