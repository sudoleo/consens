/**
 * What the person at this computer decides about it: the window of the desktop
 * app, the terminal, and a terminal while no program runs all end here. It has
 * no route in api.mjs, because whoever gets here needs no signature.
 */
import { LEVELS, Refusal, above } from "./access.mjs";
import { noSpace } from "./paths.mjs";
import { plainText, visible } from "./proof.mjs";
import { PROVIDERS, setCommands } from "./providers/index.mjs";

const text = (value) => (typeof value === "string" ? value : "");

const DO = {
  show: () => "",
  grant: ({ access }, { level }) => (access.grant(level) ? "" : "invalid"),
  folder: ({ access }, { path }) => access.addFolder(text(path)),
  remove: ({ access }, { id }) => access.removeFolder(text(id)) || "",
  approve: ({ access }, { id }) => (access.approve(text(id)) ? "" : "over"),
  /** From a terminal, for the window. */
  ask: ({ access }, { what, ids }) => {
    const wanted = PROVIDERS.filter((id) => Array.isArray(ids) && ids.includes(id));
    if (what !== "commands" || !wanted.length) return "invalid";
    access.askCommands(wanted);
    return "";
  },
  /** The yes to that question. `ids` are the providers the window named, and it holds for those and no others. */
  commands: ({ access, paths }, { ids }) => {
    if (!Array.isArray(ids) || !ids.length) return "invalid";
    const { commands } = access;
    if (commands.length !== ids.length || !commands.every((id) => ids.includes(id))) return "over";
    for (const id of commands) setCommands(paths, id, true);
    access.commandsGiven();
    return "";
  },
  /** Without an id it is a no to the open question for access, a folder or commands. */
  decline: ({ access }, { id }) => (access.decline(text(id)) ? "" : "over"),
  forget: ({ access }, { id }) => access.removeDevice(text(id)) || "",
  decide: ({ runs }, { chat, request, id, ...answer }) => (runs ? runs.decide(text(chat), text(request), text(id), answer) : "over"),
};

/** What may be said outside the app's window where there is one: to do less, never more, and a question for the window. `most` is what is granted now. */
export const onlyLess = (request, most) => ["show", "remove", "forget", "decline", "ask"].includes(request?.do) || (request?.do === "decide" && request.action === "deny")
  || (request?.do === "grant" && LEVELS.includes(request.level) && Boolean(most) && above(most, request.level));

/** Resolves to why it did not work, or "". `program` has `access` and `paths`, and `runs` while one runs. */
export async function decideHere(program, request) {
  const what = request && typeof request === "object" ? request.do : "";
  if (!Object.hasOwn(DO, what)) return "invalid";
  try {
    return await DO[what](program, request);
  } catch (error) {
    if (error instanceof Refusal) return "over";
    return noSpace(error) ? "disk_full" : "failed";
  }
}

/** A question as it may stand in a window or a terminal. The AI, a page it read or a stranger may have written every word of it. `folder` is where a command wants to run; the page does not get a path outside. */
export function shownHold({ access, request, choices, options, ...hold }, folder = "") {
  if (hold.kind === "ask") {
    return { ...hold, request: visible(request), options: options.map(({ label, description }) => ({ label: plainText(label, 200), description: plainText(description, 1000) })) };
  }
  return {
    ...hold,
    access: access.kind === "command" ? { kind: "command", command: visible(access.command), why: plainText(access.why, 500), folder: plainText(folder, 500) }
      : { kind: "network", host: visible(access.host), ...(access.page ? { page: true } : {}) },
  };
}
