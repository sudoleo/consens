/**
 * A new chat that begins with another one's messages up to one of its answers,
 * as consens makes it for its own chats (app/services/chat_branches.py). For a
 * question on the side (beside.mjs) that is what it knew of the chat it belongs
 * to, then its own messages.
 *
 * Copied is what was said, with its files. What a turn is to its own chat stays
 * there: a check that still runs, the choice between several answers, the way
 * to go on after a cut. No provider's record is copied either, so the first
 * question brings the conversation along. The turns keep their ids: the next
 * one's is made from its own chat, so none can meet a copied one.
 *
 * The new chat works where the old one does and may do no more: folder, level,
 * and whether every question needs a signature. It counts as signed only when
 * every chat its messages come from does. Unless what was said on the side is
 * signed as well, it begins on the lowest level. What the person allowed a chat for
 * good was allowed that one. A project stays as it is, and of the chat's own
 * folder the new one gets a copy as it is now: nobody keeps older versions.
 */
import fs from "node:fs";
import path from "node:path";

import { OWN, keyed } from "./access.mjs";
import { answerLabel, answerText } from "./frames.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { privateDir } from "./paths.mjs";
import { TITLE_CHARS, deriveTitle } from "./store.mjs";
import { gistOf } from "./tasks.mjs";
import { copyWorkspace, createWorkspace, recoveryDir, removeWorkspace } from "./workspace.mjs";

const LISTED_QUESTION = 500;
const no = (code) => { throw Object.assign(new Error(code), { code }); };

/** As a second copy of a file is named. */
export function nextTitle(title) {
  const [, name, number] = /^(.*\S) \((\d{1,3})\)$/.exec(title.trim()) || [null, title.trim(), 1];
  const suffix = ` (${Number(number) + 1})`;
  return name ? deriveTitle(name.slice(0, TITLE_CHARS - suffix.length).trimEnd() + suffix) : "";
}

const COPIED = ["schema_version", "id", "provider", "status", "question", "mode", "execution_mode", "deep_search", "selected_models", "consensus_model",
  "created_at", "updated_at", "completed_at", "failed_at", "error_code", "withheld", "client_request_id", "assistant_response", "agent_settings", "agent_activity",
  "agent_reasoning_truncated", "agent_usage", "agent_finish_reason", "agent_review", "agent_failure", "attachments", "changes", "sources", "made_images", "brought", "carried", "place_names"];

function copied(turn, chat, position) {
  const copy = { ...structuredClone(Object.fromEntries(COPIED.filter((name) => name in turn).map((name) => [name, turn[name]]))), chat_id: chat, position };
  // The quotation survives a branch, the right to supply missing files (brings) does not.
  if (turn.brings || turn.imported_history) copy.imported_history = true;
  const { side: _side, temporary: _temporary, several, picked, ...settings } = copy.agent_settings;
  // The others' answers belong to the chat they were given in. Nobody chose: then all of them stand in the text.
  if (several && !picked) {
    settings.model_id = "";
    copy.assistant_response = answerText(turn);
  }
  settings.label = answerLabel(turn.agent_settings);
  copy.agent_settings = settings;
  // What still runs belongs to the other chat, and only there somebody writes down how it ended.
  if (copy.agent_activity) copy.agent_activity = copy.agent_activity.filter(({ status }) => status !== "running");
  if (several) copy.agent_activity = copy.agent_activity.filter(({ name }) => name !== "ask_several");
  if (copy.agent_review?.status === "running") delete copy.agent_review;
  if (copy.agent_failure) delete copy.agent_failure.resumable;
  // Taken back is what the chat did that has the versions for it.
  if (copy.changes) copy.changes.files = copy.changes.files.map(({ undo: _undo, ...file }) => file);
  for (const name of ["attachments", "brought"]) if (copy[name]) copy[name] = copy[name].map(({ placed: _placed, ...file }) => file);
  return copy;
}

export class Branches {
  constructor(runs, { shown = (turn) => turn } = {}) {
    Object.assign(this, { runs, shown });
  }

  /** `turnId`: the answer it goes on from, the newest finished one without it. Resolves to the new chat, or throws with a `code`. */
  async make(id, turnId = "") {
    const { store } = this.runs;
    // What the turns say of their files and what stands in the folder are copied one after the other.
    await this.runs.undo.settled(store.get(id)?.side_of || id);
    const source = store.get(id);
    if (!source) no("chat_not_found");
    const main = source.side_of ? store.get(source.side_of) : source;
    if (!main) no("chat_not_found");
    if (main.temporary) no("temporary_chat");
    const chosen = turnId ? store.findTurn(id, turnId) : null;
    if (turnId && !chosen) no("chat_not_found");
    if (chosen?.status === "pending") no("answer_unavailable");
    const over = ({ status }) => status !== "pending";
    const own = store.turnsAfter(id, 0, chosen?.position).filter(over);
    if (!own.length) no("answer_unavailable");
    const known = main === source ? 0 : Math.max(...own.map(({ agent_settings: { side } }) => side?.position || 0));
    const parts = [...(known ? [[main.id, store.turnsAfter(main.id, 0, known).filter(over)]] : []), [id, own]];

    const chat = store.create({ title: nextTitle(main.title) });
    try {
      return await this.fill(chat, main, parts);
    } catch (error) {
      await this.undo(chat.id);
      throw error;
    }
  }

  async fill(chat, main, parts) {
    const { runs } = this;
    const { store } = runs;
    const { id } = chat;
    const signed = [main.id, ...parts.map(([from]) => from)].every((from) => store.get(from)?.signed === true);
    const turns = [];
    for (const [from, given] of parts) {
      for (const turn of given) turns.push(copied(this.shown(turn), id, turns.length + 1));
      this.files(from, id, given);
    }
    for (const turn of turns) store.saveTurn(turn);
    const from = runs.made(main.folder) ? store.get(main.id).folder : "";
    if (from) await this.folder(id, from, main.title);
    const last = turns.at(-1);
    const answered = turns.findLast((turn) => turn.assistant_response);
    const { helping } = store.get(main.id);
    const { branching: _branching, ...made } = store.get(id) || no("chat_not_found");
    const project = main.project || OWN;
    const apart = parts.some(([other]) => other !== main.id && store.get(other)?.signed !== true);
    // From here on it is in the list.
    store.save({
      ...made, ...(store.get(main.id)?.autoOff ? { autoOff: true } : {}), ...(main.coordinates ? { coordinates: true } : {}),
      ...(main.isolated || main.started_by ? { isolated: true, apart: true, moved: { after: turns.length, branch: true } } : {}),
      project: apart ? { ...project, access: "own" } : project, ...(keyed(main) ? { keyed: true } : {}), ...(helping ? { helping } : {}), signed, updated_at: new Date().toISOString(),
      // Its changes stay with the other one; this one gets a copy of its own as soon as it works.
      ...(main.twin || main.apart ? { apart: true, ...this.from(main), moved: { after: turns.length, branch: true } } : {}),
      turn_count: turns.length, turns: turns.map((turn) => turn.id), query: last.question.slice(0, LISTED_QUESTION).toWellFormed(), model_label: last.agent_settings.label,
      attachment_count: last.attachments?.length || 0, provider: (answered || last).provider, unseen: null, ...(answered ? { answered: true } : {}),
      gist: last.status === "completed" ? gistOf(last.assistant_response) : "",
    });
    return store.get(id);
  }

  /** It begins with what the other one has committed, and is meant to go where that is. */
  from({ twin, resume }) {
    const { projects: { copies } } = this.runs;
    let base = resume?.branch || resume?.from?.base, into = resume?.from?.into || resume?.from?.far || resume?.from?.name, commit = resume?.commit || resume?.from?.commit;
    try {
      const went = twin && copies.went(twin.id);
      // The one it was made with is meant where nothing else is known.
      if (went) [base, into, commit] = [went.branch, went.from?.into || went.from?.far || went.from?.name, went.commit];
    } catch { /* nobody can tell any more, and then it begins with the project */ }
    return base || commit ? { resume: { from: { ...(base ? { base } : {}), ...(into ? { into } : {}), ...(commit ? { commit } : {}) } } } : {};
  }

  /** What was attached to these messages or came out of them, and what is shown of their changes. */
  files(from, to, turns) {
    const { store, changes } = this.runs;
    const ids = new Set(turns.map(({ id }) => id));
    const sent = new Set(turns.flatMap(({ attachments = [] }) => attachments.map(({ id }) => id)));
    // A picture delivered during an answer belongs to its message in the
    // activity, independently of the files attached to the first question.
    for (const turn of turns) for (const step of turn.agent_activity || []) {
      if (step.from_user) for (const file of step.note_files || []) sent.add(file.id);
    }
    for (const file of store.files(from)) if (sent.has(file.id) || ids.has(file.turn_id)) store.saveFile(to, file, store.bytes(from, file.id));
    if (!changes?.kept) return;
    for (const id of ids) {
      const shown = path.join(changes.kept(from), `${id}.json`);
      if (fs.existsSync(shown)) fs.copyFileSync(shown, path.join(privateDir(changes.kept(to)), `${id}.json`));
    }
  }

  async folder(id, source, title) {
    const { files, store } = this.runs;
    const folder = createWorkspace(files, title);
    const made = identityOf(folder);
    // On the disk before anything is copied, so that it can go again after a crash (`tidy`).
    store.save({ ...store.get(id), folder, folder_at: made, branching: true });
    const at = identityOf(source);
    await copyWorkspace(source, folder, () => {
      if (!sameFolder(at, identityOf(source)) || !sameFolder(made, identityOf(folder))) no("folder_gone");
    });
  }

  /** A failed copy may already contain files written by another program. */
  async undo(id) {
    const { store, files, log } = this.runs;
    const { folder, folder_at: made } = store.get(id) || {};
    try {
      if (folder && made) await removeWorkspace(files, folder, made, recoveryDir(store.dir));
      store.delete(id);
    } catch (error) {
      log("clean_failed", { error: error.code || error.name });
    }
  }

  /** Those this program did not finish when it ended last. */
  async tidy() {
    for (const { id, branching } of [...this.runs.store.chats.values()]) if (branching) await this.undo(id);
  }
}
