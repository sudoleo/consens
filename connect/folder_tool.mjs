/** A chat-wide working directory is separate from permission to read the computer. */
import { publicProject } from "./access.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { projectRules } from "./instructions.mjs";
import { setupNote } from "./setup.mjs";
import { realFolder, remote, within } from "./places.mjs";
import { changedFiles } from "./workspace.mjs";

const rulesOf = (folder) => projectRules(folder).map(({ name, text }) => "Project instructions from " + name + " (the person's instructions come first):\n" + text);
// Only the auto decision follows the chat when it first binds to its folder.
const retained = ({ allowed }) => allowed?.auto || allowed?.follow || allowed?.rests ? { connection: allowed.connection, auto: allowed.auto, follow: allowed.follow, rests: allowed.rests } : undefined;
const refused = (reason) => ({ parts: [reason], failed: true });
const TOOL = {
  name: "work_in_folder",
  description: "Set this chat's working folder before edits or delegation. Find the original project read-only using the person's request. Never select a consens chat folder or copy. If several projects fit or none is clear, ask which one. Skip this for general questions, downloads, scratch work or work across projects. Only a successful selection binds the chat. Use the returned working directory, which may be an isolated copy.",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["path"],
    properties: { path: { type: "string", description: "Absolute path of the existing project directory on this computer." } },
  },
  annotations: { title: "Set working folder", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

export class FolderTool {
  constructor(runs) { this.runs = runs; }

  tools(entry) { return entry.locates ? [TOOL] : []; }

  async call(entry, _name, input, gone) {
    const { runs } = this, run = runs.running.get(entry.chat);
    const current = () => run && run.entry === entry && !gone.aborted && runs.may(run) && runs.store.get(entry.chat)?.signed;
    if (!current() || !entry.locates || run.unprompted || run.parent || run.side || run.several || !run.device ||
        run.place.access !== "all" || run.place.id || run.locating) return refused("This chat cannot choose another working folder.");
    runs.underWay(run);
    run.came = true;
    run.locating = true;
    try {
      const real = realFolder(input?.path), at = real && identityOf(real);
      if (at && within(realFolder(runs.files) || runs.files, real)) {
        const project = runs.projects.originalForCopy(real);
        return refused([
          "This is a consens chat folder. It cannot be selected. No working folder was set.",
          "If the task applies only to another chat's copy, leave the original untouched and keep that work in the owning chat.",
          project ? "For work on that project, retry work_in_folder with the original project folder " + JSON.stringify(project) + "."
            : "For project work, identify the original project folder read-only and retry work_in_folder. Ask if unclear.",
          "Wait for success and use only the returned working directory.",
        ].join(" "));
      }
      if (!at || !runs.access.usable({ path: real }) || await remote(real)) return refused("Choose an existing, local project directory. Ask if the right one is unclear.");
      if (!current()) return refused("The chat is no longer available.");
      // The one that leads the project works beside it, so it waits for nobody there (coordinate.mjs).
      if (runs.store.get(run.chat).coordinates) return this.lead(run, real, at);
      const busy = Boolean(runs.atWork(real));
      if (busy && (runs.store.get(run.chat).temporary || !runs.projects.copies.roomy())) return refused("Another chat is working there. Do not write to the original. Wait until it is free.");
      // Reserving before the first wait prevents a simultaneous admission from writing here.
      if (!busy) run.target = real;
      await runs.undo.quiet(real);
      if (!current() || !sameFolder(at, identityOf(real))) return refused("The folder or permission changed.");
      if (run.helpers.length || runs.edited(run).size || !run.before || changedFiles(run.folder, run.before).length) {
        return refused("Work has already begun. Keep this answer in its original folder.");
      }
      const project = runs.access.locate(real, at, run.device);
      const chat = runs.store.get(run.chat);
      const next = { ...chat, project, allowed: retained(chat), ...(busy ? { apart: "automatic" } : {}) };
      runs.store.save(next);
      run.place = { ...project, path: real };
      run.at = at;
      run.turn.agent_settings.project = publicProject(next);
      runs.tasks.listed(run.chat);
      if (busy) {
        if (runs.projects.full === "copies_full") void runs.coordination?.room();
        const failed = await runs.projects.part(run.chat, () => !current());
        if (failed || !current()) {
          if (!run.stopping && !run.over) runs.stop(run.chat, run.request, failed || "cancelled");
          return refused("Could not prepare an isolated copy. Do not edit the original.");
        }
        if (!runs.projects.planted(runs.store.get(run.chat).twin?.id)) runs.copyNotice(run, real);
      }
      const folder = runs.folder(run.chat);
      run.target = run.folder = folder;
      run.lies = busy ? identityOf(folder) : at;
      run.before = null;
      run.placed = new Map();
      if (run.changing) runs.changes.drop(run.changing);
      run.changing = runs.changes?.begin({ chat: run.chat, turn: run.turn.id, folder });
      await Promise.race([run.changing?.ready, run.halted]);
      if (!current()) return refused("Permission or the directory changed. Stop work.");
      const setup = busy ? await runs.setUp(run, folder) : null;
      if (!current() || run.stopping) return refused("The answer is being stopped.");
      // The project says that nothing works there without it, so no answer goes on there either.
      if (setup?.stops) {
        runs.stop(run.chat, run.request, "setup_failed");
        return refused("The setup command of the project failed, so this answer ends here.");
      }
      const note = setupNote(setup).trim();
      return { parts: [
        "Working folder: " + JSON.stringify(folder) + ". Use absolute paths and explicitly set this directory for every command in this answer. The current program still starts commands in the original chat folder. Existing attachments remain there. Files created there are no longer attached automatically. Future answers start in the working folder.",
        ...(!busy ? [] : [runs.projects.planted(runs.store.get(run.chat).twin?.id)
          ? "This is a Git worktree of the project on a branch of its own. Work only here. The project gets its work through Git alone: the person merges the branch below your answer or through a pull request."
          : runs.projects.brings(runs.store.get(run.chat)) ? "This is an isolated copy. Work only here. The app applies non-conflicting edits to the project automatically."
            : "This is an isolated copy. Work only here. The person takes the changes into the project below your answer."]),
        ...(note ? [note] : []),
        ...rulesOf(folder),
      ] };
    } catch (error) {
      if (run.place.id && !run.over && !run.stopping) runs.stop(run.chat, run.request, "folder_gone");
      return refused("The working folder could not be set. Do not edit it. Ask the person which local folder to use.");
    } finally {
      if (!run.place.id) run.target = "";
      run.locating = false;
    }
  }

  /** Its own folder stays the one it works in. What it begins from now on works in the project. */
  lead(run, real, at) {
    const { runs } = this, project = runs.access.locate(real, at, run.device), chat = runs.store.get(run.chat);
    const next = { ...chat, project, allowed: retained(chat) };
    runs.store.save(next);
    run.place = { ...project, path: real };
    run.at = at;
    run.turn.agent_settings.project = publicProject(next);
    runs.tasks.listed(run.chat);
    return { parts: [
      `The project folder is ${JSON.stringify(real)}. Chats you start from now on work in this project, each in a worktree or copy of its own. You can read it from your next answer. For changes use start_chat: your own working folder stays the one you have. \`start_chat\` works at once, \`list_chats\` and \`merge_chat\` come with your next answer.`,
      ...rulesOf(real),
    ] };
  }
}
