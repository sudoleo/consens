/**
 * One question to several models at once. Each of them answers in a chat of its
 * own that belongs to the turn (as a helper's does, helpers.mjs), but knows the
 * whole conversation and has a copy of the working folder to itself, so no two
 * of them write into the same file. The person takes one of the answers: the
 * chat goes on with its text, its folder and its provider's own record of it. In
 * a project of the person's the chat stays there, and its agent brings over what
 * the answer changed (projects.mjs). The others stay readable.
 */
import { answerLabel } from "./frames.mjs";
import { gistOf } from "./tasks.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { noSpace } from "./paths.mjs";
import { sessionsOf } from "./store.mjs";
import { copyWorkspace, createWorkspace, recoveryDir, removeWorkspace } from "./workspace.mjs";

/** Which folder a chat works in, to be handed on. The questions of whoever gets it say nothing of whose it is (`proves`, runs.mjs). */
const lying = ({ folder, folder_at }) => ({ folder, folder_at, proves: folder && !folder_at ? 0 : undefined });
const noteOf = ({ id }) => id.slice(id.lastIndexOf("/note-") + 6);

export const MOST_ANSWERS = 4;
const NAME = "ask_several";

const entryOf = (turn) => turn?.agent_activity.find((item) => item.name === NAME);

/** Whether a turn asked several models and nobody has taken one of the answers yet. */
export const undecided = (turn) => Boolean(turn?.agent_settings.several && !turn.agent_settings.picked);

export class Several {
  constructor(runs) {
    this.runs = runs;
  }

  /** Does the work of the turn: it only waits for the others, so it takes no place among the running ones. */
  async drive(run) {
    const { runs } = this;
    const { helpers, store, files } = runs;
    const call = { run, id: "several", name: NAME, helpers: [] };
    runs.intact(run);
    const refused = await runs.parted(run);
    if (refused || run.stopping || run.over) return runs.end(run, { k: "failed", code: run.stopping || refused || "interrupted" });
    const from = store.get(run.chat);
    const project = runs.projects.where(from);
    const source = !project && runs.made(from.folder) ? from.folder : "";
    // Until everything is copied nobody may put the folder back to how it was: whether a copy has that is told by the question it came after (`Undo.moved`).
    run.folder = project || source;
    run.lies = run.folder && identityOf(run.folder);
    if (run.folder) await runs.undo.quiet(run.folder);
    if (run.stopping || run.over) return runs.end(run, { k: "failed", code: run.stopping || "interrupted" });
    // In a project it has no folder at all until it has a copy. `made` is the one that is its alone, and nobody else's may ever be emptied.
    const ours = run.several.map((one) => {
      const made = project ? "" : createWorkspace(files, `${from.title} ${one.label}`);
      const which = made && identityOf(made);
      return Object.assign(helpers.prepare(call, { ...one, title: one.label, task: run.turn.question, dictated: run.turn.agent_settings.dictated, own: true, folder: made, folder_at: which, files: run.turn.attachments || [] }), { made, which });
    });
    helpers.write(call);
    // On the disk before anything is copied: a folder nobody knows of could never go again.
    let kept = runs.saveNow(run);
    const waiting = helpers.until(run, ours);
    const over = () => Boolean(run.stopping || run.over);
    const copying = Promise.all(ours.map((one) => {
      const { id, request } = one.helper;
      const dropped = () => over() || store.stopped(id).includes(request);
      if (dropped()) return "cancelled";
      return project ? runs.projects.copy(id, project, `${from.title} ${one.label}`, dropped) : this.copy(one, source);
    }));
    const copied = await Promise.race([copying, run.halted.then(() => [])]);
    run.folder = "";
    if (run.stopping) copying.then(() => { for (const one of ours) this.empty(one); });
    if (project) {
      // Before any of them begins: whoever takes an answer after a crash has to know that it worked in a copy.
      for (const { helper } of ours) if (runs.projects.there(helper.id)) helper.copy = true;
      if (!over() && ours.some(({ helper }) => helper.copy && !runs.projects.planted(store.get(helper.id)?.copy))) runs.copyNotice(run, project, true);
      helpers.write(call);
      kept = runs.saveNow(run) && kept;
    }
    for (const [index, one] of ours.entries()) {
      // The copy took its time. What was said of the plan or by the person meanwhile holds for a question that was not asked yet.
      const { id, request } = one.helper;
      const dropped = store.stopped(id).includes(request);
      const code = run.stopping || (run.over && "interrupted") || copied[index] || (dropped && "cancelled");
      if (dropped && !run.stopping) this.empty(one);
      const spent = run.spentPlans?.[one.provider];
      if (code || spent) helpers.finish(one, { agent_failure: code ? { code } : spent });
      else helpers.begin(one, kept);
    }
    await waiting;
    helpers.write(call);
    if (ours.some(({ text }) => text)) return runs.end(run, { k: "done" });
    const failed = ours.find(({ reason }) => reason)?.helper;
    runs.end(run, { k: "failed", code: run.stopping || failed?.code, resets_at: failed?.resets_at && Date.parse(failed.resets_at) / 1000 });
  }

  /** Resolves to why there is no copy, or to "". */
  async copy(one, source) {
    const { helper } = one;
    const { store, log } = this.runs;
    const folder = store.get(helper.id)?.folder;
    if (!source || !folder) return "";
    const at = identityOf(source);
    const same = () => sameFolder(at, identityOf(source)) && sameFolder(one.which, identityOf(folder));
    const still = () => { if (!same()) throw Object.assign(new Error("folder"), { code: "folder_gone" }); };
    try {
      await copyWorkspace(source, folder, still);
      return "";
    } catch (error) {
      log("copy_failed", { chat: helper.id, error: error.code || error.name });
      const there = same();
      // Somebody else put a file there already, so it is not this program's alone.
      if (error.code === "EEXIST") one.made = "";
      this.empty(one);
      return !there ? "folder_gone" : noSpace(error) ? "disk_full" : "program_error";
    }
  }

  /** A helper can have written something even before the copy completed. */
  async empty({ helper, made, which }) {
    const { store, projects, files } = this.runs;
    const chat = store.get(helper.id);
    if (chat?.copy) await projects.drop(helper.id);
    if (!made || chat?.folder !== made) return;
    try {
      await removeWorkspace(files, made, which, recoveryDir(store.dir));
    } catch { /* it stays, as every folder with something in it */ }
  }

  answering(run) {
    return run.helpers.map(({ helper }) => helper).filter(({ state }) => state === "queued" || state === "running");
  }

  /** What the person writes meanwhile goes to every model that still answers. */
  note(run, id, text, dictated) {
    const known = run.notes.get(id);
    if (known) return known.text === text && known.sent;
    const before = run.turn.unread_notes;
    // First of all, for one of them may read it before the others have it.
    run.turn.unread_notes = [...before || [], { id, text, ...(dictated ? { dictated } : {}) }];
    const note = { text, dictated, read: false };
    run.notes.set(id, note);
    note.sent = Promise.all(this.answering(run).map((helper) => this.runs.note(helper.id, helper.request, { id, text, dictated }))).then((taken) => {
      if (!taken.includes(true)) {
        run.notes.delete(id);
        this.runs.delivered(run, id);
        return false;
      }
      // Written down with its end already, and since then an answer may have been taken.
      if (!run.over) this.runs.saveNow(run);
      return true;
    });
    return note.sent;
  }

  /** Taken back from all of them, or it stays: once one has read it, the others get it as well. */
  async withdraw(run, id, note) {
    const all = run.helpers.map(({ helper }) => helper);
    const given = await Promise.all(all.map((helper) => this.runs.withdraw(helper.id, helper.request, id)));
    if (given.every(Boolean) && !note.read) return true;
    const left = this.answering(run);
    await Promise.all(all.filter((helper, index) => given[index] && left.includes(helper)).map((helper) => this.runs.note(helper.id, helper.request, { id, text: note.text, dictated: note.dictated })));
    return false;
  }

  /** The first of them has read it. Those that did not say so in their own turns (`taken`). */
  read(run, id) {
    const note = run.notes.get(id);
    if (!note || note.read || run.over) return;
    this.runs.delivered(run, id);
    run.writer.handle({ k: "note", id, text: note.text, dictated: note.dictated });
    this.runs.saveNow(run);
  }

  async hurry(run, id) {
    return (await Promise.all(this.answering(run).map((helper) => this.runs.hurry(helper.id, id)))).includes(true);
  }

  /**
   * All answers under their models' names are the text of the turn, so whoever
   * reads it (the next model, a copy, an older page) has all of them. `at` says
   * where each one stands in it.
   */
  gather(turn) {
    const answers = entryOf(turn)?.helpers || [];
    let text = "";
    turn.agent_settings.several = turn.agent_settings.several.map((one, index) => {
      // One that broke off cannot be taken, but what it wrote can be read.
      const answer = answers[index] && this.lastOf(answers[index].id);
      const words = answer?.assistant_response;
      if (!words) return one;
      const settings = answer.agent_settings;
      const label = answerLabel(settings);
      // Recovery can read a finished child before its final activity reached the parent.
      const evidence = settings.answered_model ? { answered_model: settings.answered_model } : {};
      Object.assign(answers[index], { label, title: label, ...evidence });
      text += `${text && "\n\n"}## ${label}\n\n`;
      const from = text.length;
      text += words;
      return { ...one, label, ...evidence, at: [from, text.length] };
    });
    turn.assistant_response = text;
  }

  lastOf(id) {
    const { store } = this.runs;
    const chat = store.get(id);
    return chat && store.shown(() => store.turn(id, chat.turn_count));
  }

  answerOf(id) {
    const turn = this.lastOf(id);
    return turn?.status === "completed" && turn.assistant_response ? turn : null;
  }

  /** Which answer a new question goes on from when the person takes none by name: that of the model it is for. */
  fitting(turn, modelId) {
    if (!undecided(turn)) return "";
    return (entryOf(turn)?.helpers || []).find(({ id }) => this.answerOf(id)?.agent_settings.model_id === modelId)?.id || "";
  }

  /** Whether the person can still choose between the answers this chat ends with. */
  offered(chatId) {
    const turn = this.lastOf(chatId);
    return undecided(turn) && Boolean(entryOf(turn)?.helpers.some(({ id }) => this.answerOf(id)));
  }

  /** Before one of the answers can be taken, by its name or with the next question: the chat then leaves its folder, so nothing may still be written there for it. */
  async settled(chatId) {
    if (this.runs.store.get(chatId) && undecided(this.lastOf(chatId))) await this.runs.undo.settled(chatId);
  }

  /** Whether the chat can go on with this answer: only from its last turn, and only with one that is there. */
  offers(chatId, turn, id) {
    return turn.position === this.runs.store.get(chatId).turn_count && [undefined, id].includes(turn.agent_settings.picked)
      && Boolean(entryOf(turn)?.helpers.some((helper) => helper.id === id) && this.answerOf(id));
  }

  /**
   * The chat goes on with this answer, as if only this model had been asked.
   * It is several files on the disk, so what is to happen is written down
   * first: after a crash in between `settle` does the rest.
   */
  pick(chatId, turn, id) {
    if (turn.agent_settings.picked === id) return turn;
    const { store } = this.runs;
    const chat = store.get(chatId);
    const child = store.get(id);
    const { provider } = this.answerOf(id);
    const { id: session, home = id, origin, memory, who, saves, told, noted, auto } = child.sessions[provider] || {};
    // Not whether its copy is still there: the turn says for good where the answer worked.
    const beside = entryOf(turn).helpers.find((helper) => helper.id === id).copy === true || Boolean(child.copy);
    store.save({
      ...chat, picking: {
        position: turn.position, answer: id,
        ...(beside ? { folder: chat.folder, folder_at: chat.folder_at, proves: chat.proves, left: lying(child) } : { ...lying(child), left: lying(chat) }),
        // The provider's own record stays where it was written, and belongs to the folder it was written in.
        sessions: session && !beside ? { [provider]: { id: session, ...(origin ? { origin } : {}), ...(memory === undefined ? {} : { memory }), ...(who ? { who } : {}), ...(saves ? { saves } : {}), ...(told ? { told } : {}), ...(noted ? { noted } : {}), ...(auto ? { auto } : {}), seen: turn.position, home } } : {},
      },
    });
    return this.settle(chatId);
  }

  settle(chatId) {
    const { runs } = this;
    const { store } = runs;
    const { picking, ...chat } = store.get(chatId);
    if (!picking) return null;
    const { position, answer: id, folder, folder_at, proves, left, sessions } = picking;
    let turn = store.turn(chatId, position);
    if (turn.agent_settings.picked !== id) {
      const copied = [];
      try {
        for (const file of store.files(id)) {
          store.saveFile(chatId, { ...file, turn_id: turn.id }, store.bytes(id, file.id));
          copied.push(file.id);
        }
        turn = this.taken(turn, id);
        store.saveTurn(turn);
      } catch (error) {
        // A file that refused the copy may already belong to the chat.
        for (const file of copied) store.dropFile(chatId, file);
        store.keep(chat);
        throw error;
      }
    }
    // A program that is ready for the chat stands in the folder it leaves now.
    runs.closeWarm(chatId);
    const child = store.get(id);
    if (child) store.keep({ ...child, ...left, sessions: {}, past: sessionsOf(child), ...(child.copy ? { chosen: true } : {}) });
    this.clear(chatId, turn.id, id);
    const open = folder && chat.folder && folder !== chat.folder ? runs.undo.moved(chatId, chat.folder, folder, position) : [];
    store.keep({
      ...chat, folder, folder_at, proves, sessions, past: sessionsOf(chat), answered: true, provider: turn.provider, model_label: answerLabel(turn.agent_settings), gist: gistOf(turn.assistant_response), unseen: null,
    });
    void runs.undo.again(chatId, open);
    runs.tasks.changed(chatId);
    return turn;
  }

  /** Wait for every program to finish before checking whether an unchosen copy can go. */
  clear(chatId, turnId, chosen) {
    const { store, projects, running, leaving } = this.runs;
    for (const { id, parent, copy } of store.children(chatId)) {
      if (!copy || id === chosen || parent.turn !== turnId) continue;
      projects.drop(id, Promise.resolve(running.get(id)?.finished).then(() => Promise.all([...leaving])), store.get(chosen)?.copy);
    }
  }

  /** The turn as this model alone would have left it. */
  taken(turn, id) {
    const answer = this.answerOf(id);
    const own = turn.agent_activity.filter((item) => item.name === NAME);
    // What the person wrote meanwhile and only others have read is unread now.
    const { unread_notes: waiting = [], ...rest } = turn;
    const read = new Set(answer.agent_activity.filter((item) => item.from_user).map(noteOf));
    const notes = [...turn.agent_activity.filter((item) => item.from_user).map((item) => ({ id: noteOf(item), text: item.text, ...(item.dictated ? { dictated: true } : {}) })), ...waiting, ...answer.unread_notes || []];
    const unread = [...new Map(notes.filter((note) => !read.has(note.id)).map((note) => [note.id, note])).values()];
    const placed = new Map((answer.attachments || []).map((file) => [file.id, file.placed]));
    return {
      ...rest, provider: answer.provider, assistant_response: answer.assistant_response, selected_models: answer.selected_models, consensus_model: answer.consensus_model,
      agent_settings: { ...answer.agent_settings, file_ids: turn.agent_settings.file_ids, several: turn.agent_settings.several.map(({ at: _at, ...one }) => one), picked: id },
      agent_activity: [...own, ...answer.agent_activity.filter((item) => !own.some((other) => other.id === item.id))],
      ...(turn.attachments ? { attachments: turn.attachments.map((file) => ({ ...file, ...(placed.get(file.id) ? { placed: placed.get(file.id) } : {}) })) } : {}),
      ...(unread.length ? { unread_notes: unread } : {}),
      ...(answer.agent_usage ? { agent_usage: answer.agent_usage } : {}),
    };
  }

  /** The end of a turn that has at least one answer is a good one, whatever became of the others. */
  answered(turn) {
    return Boolean(turn.agent_settings.several && entryOf(turn)?.helpers.some(({ state }) => state === "done"));
  }

  gist(turn) {
    return entryOf(turn)?.helpers.find(({ gist }) => gist)?.gist || "";
  }
}
