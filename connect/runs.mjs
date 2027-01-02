/**
 * Answers in progress: one per chat, as many at once as the computer takes
 * (slots.mjs), the others in line. A run belongs to this program, not to
 * whoever asked: a closed page or a cut link changes nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { TOOL_FIELD_LIMIT } from "./answer.mjs";
import { noSpace, privateDir, sessionDir, sweep } from "./paths.mjs";
import { realFolder } from "./places.mjs";
import { mayStayWarm } from "./resources.mjs";
import { gitOf } from "./folder.mjs";
import { FAILURES, TOOLS, Writer, answerLabel, errorFrame, finalFrame, iso, turnId } from "./frames.mjs";
import { OWN, above, keyed, publicProject } from "./access.mjs";
import { departs, sameTarget } from "./agreed.mjs";
import { Beside } from "./beside.mjs";
import { left } from "./carried.mjs";
import { chatTools } from "./chats_tool.mjs";
import { Coordination, leads } from "./coordinate.mjs";
import { fixingNote } from "./check_fixer.mjs";
import { combine } from "./combine.mjs";
import { ConsensHelpers, namedNote } from "./consens_helpers.mjs";
import { cloudNote } from "./cloud.mjs";
import { picturesNote } from "./pictures.mjs";
import { followUp } from "./corrections.mjs";
import { groundNow } from "./gate.mjs";
import { guideText, keeps, markOf, pageNote } from "./guide.mjs";
import { Helpers, MOST_HELPERS } from "./helpers.mjs";
import { Holds } from "./holds.mjs";
import { identityOf, sameFolder } from "./identity.mjs";
import { autoNote, copyNote, handedOver, history, instructions, leftNote, projectRules, withHistory } from "./instructions.mjs";
import { TOLD_RUNS, plannedNote } from "./planned.mjs";
import { NAME as MEMORY_TOOL, UNTOLD, memoryNews, versionOf } from "./memory.mjs";
import { afterPauses, pausable, questioned } from "./pause.mjs";
import { CATALOG } from "./providers/catalog.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { Questions, freed, openIn, questionsNote, spoken } from "./questions.mjs";
import { quoteNote } from "./quote_refs.mjs";
import { cutOff, resumable, withoutWork } from "./resume.mjs";
import { chosen, heardWords } from "./spoken.mjs";
import { Kept } from "./kept.mjs";
import { sealed } from "./letters.mjs";
import { Projects } from "./projects.mjs";
import { Slots } from "./slots.mjs";
import { setupNote, setupOf } from "./setup.mjs";
import { Several, undecided } from "./several.mjs";
import { askedAt, deriveTitle, sessionsOf } from "./store.mjs";
import { News } from "./news.mjs";
import { Standing } from "./standing.mjs";
import { Tasks, gistOf, helping, saidIn, stepOf } from "./tasks.mjs";
import { Shown } from "./shown.mjs";
import { Toolbox } from "./toolbox.mjs";
import { keptFiles, say } from "./text.mjs";
import { Undo, overlap } from "./undo.mjs";
import { datedName, renamedNote } from "./folder_name.mjs";
import { changedFiles, createWorkspace, folded, openWorkspace, placeAttachment, provenWorkspace, snapshot, takeResult, typeOf } from "./workspace.mjs";

/** Running and in line together. */
const MOST_TASKS = 50;
/** While something is in line, the computer is looked at again this often. */
const LOOK_AGAIN = 5000;
const MAX_RESULTS = 20;
/** Of the files of earlier questions and this one. */
const MOST_FILES = 10;
const WARM = 10 * 60_000;
/** That much longer with servers of the person's own (extras.mjs): the next question would wait until all of them have started once more. */
const WITH_SERVERS = 3;
const WARM_AT_ONCE = 3;
/** Somebody may have opened something large or pulled the plug meanwhile. */
const WARM_CHECK = 2 * 60_000;
/** How long a program that was opened while the person typed waits for the message, and with it a chat that never got one. The page uses such a chat for less long (static/js/connect-warm.js), so that none goes while its message is on the way. */
const EARLY = 5 * 60_000;
/** In ms. Claude Code notes its own start in the file a sign-in would change as well. */
const NOTED = 400;
const SAVE_EVERY = 2000;
const PROFILE_WAIT = 1000;
const PROFILE_FRESH = 10 * 60_000;
export const UNLINKED_LIMIT = 60 * 60_000;
/** Without any sign of the provider program and without a command it waits for. Longer than any known silent thinking. */
const SILENCE = 30 * 60_000;
const TOOLS_OF_CODEX = "plan_limits";
/** An interrupted provider program is killed long before that. */
export const STOP_LIMIT = 15_000;
/** How long a program that was told to end may take before its folder is looked at anyway. */
const LAST_WORDS = 2000;
/** How far back a list of tasks still counts. */
const PLAN_TURNS = 5;
/** The list searches in it and shows its beginning; the turn holds the whole question. */
const LISTED_QUESTION = 500;
const MARKS = 20;

/** Why a task has no commands (`lockOf`). */
const LOCKS = ["task", "order", "rest"];
/** Signs that an answer has said or done something, or read what the person added (`run.came`). Asked anew, it would do so twice or miss it. Asking the person and calling helpers count as well. */
const CAME = ["text", "aside", "tool", "wrote", "note"];
/** What a provider program says before its model has begun with the question. */
const BEFORE = ["status", "unstarted", "retry", "rerouted", "model"];

// The same refusal can arrive more than once and in the final answer.
// Only a longer limit should affect requests queued after the first notice.
const repeatedLimit = (run, said) => run.refused && said.code === "limit_reached"
  && (!said.resets_at || said.resets_at <= run.refused.resets_at);

function seenThrough(chat, provider, position) {
  const record = chat.sessions?.[provider];
  return record ? { ...chat, sessions: { ...chat.sessions, [provider]: { ...record, seen: position } } } : chat;
}

// A missing project still belongs to the person. A coordinating chat works beside it.
const chatFolder = (place, chat) => !((place.path && !chat.coordinates) || chat.copy);

/** The other chat behind a letter, for the page: of one that came to its end also how (coordinate.mjs). */
const sender = ({ chat, title, state, code, info, position, turn_id }, { kind, text } = {}) => ({ id: chat, title, ...(info ? { info } : {}), ...(state ? { state, ...(position ? { position, turn_id } : {}) } : {}), ...(code ? { code } : {}), ...(kind === "task" ? { task: true } : {}), ...(text ? { text } : {}) });
/** So much of all letters together stands in the turn they began: as much as one can have (coordinate.mjs). The model had them whole. */
const LETTERS_SHOWN = 30_000;
const shownOf = (text, room) => (text.length > room ? `${text.slice(0, room).toWellFormed()} […]` : text);

/** An unsent continuation must not hide the warning about work already done. */
const unsent = (turn) => turn.status === "pending" && turn.resumed && !turn.sent && !turn.begun;

const editsFile = ({ name }) => name === TOOLS.write || name === TOOLS.edit;
// Older activities only have the display label. A list and a single name can look identical.
const ambiguous = (step) => step.paths === null || step.path?.length > TOOL_FIELD_LIMIT
  || (!Array.isArray(step.paths) && (step.path?.includes(", ") || (path.sep === "/" && step.path?.includes("\\"))));
const reportedPaths = (step) => step.paths ?? (ambiguous(step) ? [] : [step.path]);
const pathsOf = (step) => reportedPaths(step).filter(name => name && !name.startsWith("…/"));
/** An answer the person had not read when another run began by itself and left nothing to tell. That run is the last turn now, so the page that shows it shows the answer as well. An earlier one that failed cannot go on any more. */
const stillUnread = ({ unseen }, { id: turn }) => (unseen ? { state: unseen.state, provider: unseen.provider, turn, request: unseen.request, ...(unseen.code ? { code: unseen.code } : {}) } : null);

/** Whether its program still holds a letter that nobody read: the chat goes on with that at once, and the program would bring it up a second time. */
const unheard = ({ notes }) => [...notes.values()].some((note) => note.letter && note.given && !note.read);

export class Runs {
  /**
   * `drivers[provider].open(options)` starts a provider program for one chat
   * and returns `{ alive, ask, note, hurry, stop, close }`. `offers` and `label` say
   * which models a helper can have (helpers.mjs). `access` says what a chat may do
   * on this computer, `extras` which of the person's own skills and servers it gets, `changes` lists what an answer changed, `copies()` makes copies
   * of a project (projects.mjs).
   * `send` reaches the server (consens_helpers.mjs, news.mjs).
   */
  constructor({ store, live, drivers, files, tmp, access, extras, changes, profile = async () => ({}), commands = () => "", awake = () => () => {}, onOutcome = () => {}, onLimits = () => {}, onChange = () => {}, log = () => {}, warmFor = WARM, mayWarm = mayStayWarm, silence = SILENCE, slots = new Slots(), refused = () => null, freeAgain = (_id, said) => said, offers, limited, label, copies, send }) {
    Object.assign(this, { store, live, drivers, files, tmp, access, extras, changes, profile, commands, awake, onOutcome, onLimits, onChange, log, warmFor, mayWarm, silence, slots, refused, freeAgain });
    /** Chat to run, those in line (`queued`) included, in the order they came. */
    this.running = new Map();
    this.tasks = new Tasks({ store, running: this.running });
    this.news = new News({ store, running: this.running, send });
    this.standing = this.tasks.standing = new Standing({ store, running: this.running, later: (id) => this.tasks.later?.of(id), send });
    this.projects = new Projects({ store, files, original: id => access.originalToken(id), of: (chat) => this.projectOf(chat), copies, log });
    this.projects.listed = (id) => this.tasks.listed(id);
    this.kept = new Kept({ store, projects: this.projects, changes, log });
    this.undo = new Undo({ store, place: (chat, folder) => this.mayWrite(chat, folder), busy: (folder) => this.atWork(folder), edited: (chat, id, own) => this.editedBy(chat, id, own),
      git: (folder) => gitOf(folder, this.projects?.repository?.home)?.common || "", log });
    this.helpers = new Helpers(this, { offers, limited, label });
    /** Others put their tools in here as well (app.mjs). */
    this.toolbox = new Toolbox([this.helpers], { log });
    this.consens = new ConsensHelpers(this, { send });
    this.several = new Several(this);
    this.beside = new Beside({ store });
    this.questions = new Questions(this);
    /** Chat to its provider program that stays ready, the longest unused first. */
    this.ready = new Map();
    /** Chat to what opens its program ahead of the message (`warmUp`). */
    this.early = new Map();
    /** Chats made for a message that has not come yet, each with the timer that takes it away again. */
    this.spares = new Map();
    this.earlyFor = EARLY;
    /** What takes away one of them nobody wrote in (api.mjs). */
    this.unused = async () => {};
    this.leaving = new Set();
    this.stoppingWriters = new Set();
    /** The temporary folders of the last programs that ended, by which what they left running is known (relief.mjs). */
    this.marks = [];
    /** Chats that are being deleted: nothing begins in them any more. */
    this.going = new Set();
    this.known = { at: 0, value: {} };
    /** What happens with an answer once it stands (checks.mjs). */
    this.after = null;
    /** Whose runs begin at set times and who hears of their end (planned.mjs). */
    this.plans = null;
    /** Who sent an answer about failed checks and hears of its end (check_fixer.mjs). */
    this.fixer = null;
    /** What the chats of a project write to each other (letters.mjs), or null. */
    this.letters = null;
    /** What the chat that coordinates a project has others do (coordinate.mjs), or null. */
    this.coordination = null;
    /** What gives a chat its name (naming.mjs), or null. */
    this.naming = null;
    /** What the person may write next (next.mjs), or null. */
    this.suggesting = null;
    /** What is asked right before anything goes to a provider (gate.mjs). */
    this.gate = null;
    /** What makes room while the computer struggles (relief.mjs). */
    this.relief = null;
  }

  /** No review more. They take no place from an answer, so they have a limit of their own. */
  get full() {
    return Boolean(this.shut) || [...this.running.values()].filter((run) => run.review).length >= this.slots.auxiliary;
  }

  get idle() {
    return this.running.size === 0;
  }

  /** The program of the chat that ended last. */
  get warm() {
    return [...this.ready.values()].at(-1) || null;
  }

  get active() { return [...this.running.values()].filter((run) => this.works(run)); }

  works(run) { return !run.queued && !run.apart && !run.review && !run.side; }

  /** Those of them that take a place. One that waits for its helpers has given its own to them, and one that waits for the person, itself or with the answer it helps, does nothing. */
  get busy() {
    return this.active.filter((run) => !run.helping && !run.holds.open && !run.paused);
  }

  /** The chat the person asked in. A helper has its rights. */
  owner(chatId) {
    const chat = this.store.get(chatId);
    return chat?.parent ? this.store.get(chat.parent.chat) : chat;
  }

  /** The person's own folder a chat works in, or "". */
  projectOf({ project, coordinates }) {
    if (!project?.id || coordinates || !this.access.still({ access: project.access, id: project.id }) || project.access === "own") return "";
    const folder = this.access.path(project.id);
    return this.access.intact({ path: folder }) ? folder : "";
  }

  /** Where a chat works: its project as long as that is still allowed, else its own folder. "" when there is none within reach. */
  placeOf(id) {
    const chat = this.store.get(id);
    // A helper, or one of several answers, has the rights of the chat it belongs to. Nobody opens its folder from the page.
    if (!chat || chat.parent) return "";
    const { access, id: folder } = publicProject(chat);
    if (access === "own" || !folder || chat.coordinates) return this.made(chat.folder) ? chat.folder : "";
    const place = this.access.still({ access, id: folder }) ? this.access.path(folder) : "";
    if (!place || !this.access.usable({ path: place })) return "";
    if (chat.twin) return this.projects.there(id) ? chat.twin.folder : "";
    return chat.apart ? "" : place;
  }

  /** Whether this program may write there on the person's click: where the chat works, and in the project that its copy, or the one an answer of it was given in, was made of. */
  mayWrite(id, folder) {
    const chat = this.store.get(id);
    if (!chat) return false;
    return (chat.project?.id && folder === chat.folder && this.made(folder)) || folder === this.placeOf(id) || ((chat.twin || chat.copy) && this.projects.reached(id) && folder === this.projects.project(id)) || (Boolean(chat.twin) && folder === this.projectOf(chat));
  }

  /** The chat whose answer works in this folder, above or below it right now, or null. A question to several models does so while it copies the folder. */
  atWork(folder) {
    const run = this.stoppingIn(folder) || [...this.running.values()].find((one) => (one.several ? !one.queued : this.works(one)) && overlap(one.target || one.folder, folder));
    const { id, title = "", temporary } = (run && this.owner(run.chat)) || {};
    return run ? { chat: id, title: temporary ? "" : title } : null;
  }

  /** Only independent writers wait. A helper shares its parent's place, even while the parent gives up its slot. */
  folderBusy(run) {
    return Boolean(run.target && !run.parent && (this.stoppingIn(run.target) || this.active.some((other) => overlap(other.target, run.target))));
  }

  stoppingIn(folder) {
    return [...this.stoppingWriters].find((writer) => overlap(writer.folder, folder));
  }

  /** The chat's answer and whatever else runs for it. */
  of(chatId) {
    return [...this.running.values()].filter((run) => run.chat === chatId);
  }

  /** What was running when this program died is over: nobody knows what it had already done. Called again and again, for a disk that does not answer yet. */
  recover() {
    // Helpers first: the turn they belong to says what became of them.
    for (const chat of [...this.store.chats.values()].sort((a, b) => Number(Boolean(b.parent)) - Number(Boolean(a.parent)))) {
      if (!chat.running || this.running.has(chat.id)) continue;
      let turn;
      try {
        turn = this.store.shown(() => this.store.turn(chat.id, chat.running));
        // The parent saves Stop before it signals the children. Only this exact attempt inherits it.
        if (chat.parent && turn?.status === "pending" && !turn.stopped) {
          const parent = this.store.known(chat.parent.chat);
          const position = parent?.running || parent?.turn_count;
          const main = position && this.store.shown(() => this.store.turn(parent.id, position));
          if (main?.stopped || main?.error_code === "cancelled") {
            const matches = (helper) => helper.id === chat.id && helper.request === turn.client_request_id;
            if (main.agent_activity?.some((item) => item.helpers?.some(matches))) turn.stopped = true;
          }
        }
      } catch {
        continue;
      }
      if (turn?.named) this.consens.over(turn.client_request_id, turn.stopped);
      if (turn?.status === "pending") {
        if (!chat.parent) this.news.interrupted(chat.id, turn);
        this.kept.after(chat.id, turn);
        this.store.keep(this.close(chat, turn, { code: turn.stopped ? "cancelled" : "interrupted" }), turn);
      } else if (turn) {
        // The turn made it to disk, but the session's progress in chat.json did not.
        const read = turn.status === "completed" && chat.sessions?.[turn.provider]?.begun === turn.position;
        const known = read ? seenThrough(chat, turn.provider, turn.position) : chat;
        this.store.keep(this.ended(known, turn));
      } else this.store.keep({ ...chat, running: 0 });
    }
    for (const chat of [...this.store.chats.values()]) {
      if (!chat.picking) continue;
      try {
        this.several.settle(chat.id);
      } catch (error) {
        this.log("pick_failed", { chat: chat.id, error: error.code || error.name });
      }
    }
    this.endAuto();
    this.undo.recover();
    this.projects.recover(this.undo);
  }

  /** null, or the code of the reason why nothing can start now. `key`: a review's place in `running` (review.mjs). */
  refusal(chat, request, key = chat) {
    // Whoever still waited for something while this program began to close.
    if (this.shut) return "device_offline";
    if (this.going.has(chat) || this.projects.replacing.has(chat)) return "cancelled";
    if (this.store.stopped(chat).includes(request)) return "cancelled";
    const full = key === chat ? [...this.running.values()].filter((run) => !run.parent && !run.review).length >= MOST_TASKS : this.full;
    // Its record is being summarized (shorten.mjs), and two programs must not write into it.
    return this.running.has(key) || (key === chat && this.running.has(`shorten ${chat}`)) || full ? "busy" : null;
  }

  /**
   * What the person still has open in a chat, "" for nothing. As long as there is
   * something, nothing begins there by itself: "undecided" between several
   * answers, "goes_on" after a limit, "busy" while a reviewer's notes on the last
   * answer are still to be worked in.
   */
  open(chatId) {
    if (!this.store.known(chatId)?.turn_count) return "";
    if (this.later?.turnOf(chatId)) return "goes_on";
    if (this.of(chatId).some(({ review, turn }) => review && ["live", "checking"].includes(turn.agent_review?.audit?.feedback?.status))) return "busy";
    return this.several.offered(chatId) ? "undecided" : "";
  }

  /** `parent` stands in the run of a helper and says whom it helps (helpers.mjs). `resume`: the person lets a cut-off answer go on. `several`: the question goes to all of these models (several.mjs). `named`: models of consens that may help with this answer, `images`: whether it may have pictures made there, `memory`: whether it may change the person's memory there, `consensChats`: whether it may look through the chats that are kept there, `cloud`: whether it may give orders to their cloud computer there, "named" where the message says so. `place`, `device` and `signed` come from access.mjs, `agreed` from agreed.mjs for what was ordered before, `signedIn` from providers.now, `guide` and `page` from guide.mjs. `later`: what it takes to go on after a limit, and how often it did already (later.mjs), null where it does not by itself. `fixing`: it is about failed checks, and the switch at the pull request sent it (check_fixer.mjs). `letters`: other chats wrote it (letters.mjs), `tamed`: one of them may do less without being asked, so this one asks as well. `coordinates`: this chat is to have others do the work on the project (coordinate.mjs). `answers`: the open questions of the chat it answers, by their ids (questions.mjs). */
  start(chatId, { request, question, dictated = false, provider, model, label, effort, files, modelId, effortId, timezone, resume = false, several = null, parent = null, named = [], images = false, memory = false, consensChats = false, cloud = false, place = parent?.run.place || { ...OWN, path: "" }, device = parent?.run.device || "", signed = false, signedIn, check = null, apart = false, base = "", askedBy = "", askedNoteId = "", later = null, planned = null, fixing = null, letters = null, tamed = false, coordinates = false, schedules = false, raises = false, suggests = false, guide, page = null, auto = "", follow = false, autoOff = false, agreed = parent?.run.agreed || null, balance = null, pledged = "", answers = null }) {
    const now = new Date().toISOString();
    let chat = this.store.get(chatId);
    // Nobody said anything just now: it began at its time, by a switch, once a plan was free again or because another chat wrote. The person's word does more in a chat than ask, and none of that is for this one to do.
    const unprompted = Boolean(planned || fixing || letters || later?.round);
    const last = several || parent || unprompted || !chat.turn_count ? null : this.store.shown(() => this.store.turn(chatId, chat.turn_count));
    const taken = this.several.fitting(last, modelId);
    if (taken) {
      this.several.pick(chatId, last, taken);
      chat = this.store.get(chatId);
    }
    const { path: _path, ...project } = place;
    // A yes was for this folder on this level and for nothing else.
    const { access: level, id } = publicProject(chat);
    const moved = level !== place.access || id !== place.id;
    // What the person gave the chat is theirs to change: with less, one that began by itself only borrows it (`ended`).
    const lent = unprompted && (moved || tamed) && chat.turn_count ? { project: chat.project, allowed: chat.allowed } : null;
    if (coordinates) chat = { ...chat, coordinates: true };
    if (moved) chat = { ...chat, allowed: undefined };
    else if (tamed && chat.allowed) chat = { ...chat, allowed: { ...chat.allowed, auto: undefined, follow: undefined } };
    // A message from a page that did not sign for the computer default cannot use it.
    if (!unprompted && !parent && !follow && chat.allowed?.follow) chat = { ...chat, allowed: { ...chat.allowed, follow: undefined } };
    if (autoOff) chat = { ...chat, autoOff: true, allowed: { ...chat.allowed, auto: undefined, follow: undefined, rests: undefined } };
    if (chat.allowed?.auto && chat.allowed.auto.consent !== 2) chat = { ...chat, allowed: { ...chat.allowed, auto: undefined } };
    // A scheduled run has its own signed order. A condition never authorizes extra access.
    if (place.access !== "own" && planned && !planned.order?.source && !tamed && signed && device && (!chat.turn_count || chat.signed) && this.access.fullAuto && !this.rests) {
      auto = device;
      follow = true;
    }
    if (place.access !== "own" && auto && !chat.autoOff && !chat.allowed?.auto && (!follow || this.access.fullAuto)) {
      chat = { ...chat, keyed: true, allowed: this.withAuto(chat.allowed, auto, follow) };
    }
    const proofs = keyed({ ...chat, project }) || keyed(this.owner(chatId));
    // The program that is ready was begun with what held before.
    if (moved || coordinates || proofs !== keyed(chat)) this.closeWarm(chatId);
    const asked = parent ? null : spoken(chat, unprompted || resume ? null : answers);
    const wasOpen = asked && openIn(chat).length > 0, settles = asked && asked.chat.questions?.length !== chat.questions?.length;
    if (asked) chat = asked.chat;
    const position = chat.turn_count + 1;
    // What the page offers for the next message (agent-chat.js preferredSource).
    const theirs = unprompted && !balance && chat.turn_count ? chosen(this.store.turn(chatId, chat.turn_count)) : undefined;
    const settings = {
      model_id: modelId, model, label, reasoning_effort: effortId, file_ids: files.map((file) => file.id),
      selection: { model_id: modelId, reasoning_effort: effortId }, project: publicProject({ ...chat, ...(apart ? { apart } : {}), allowed: undefined, keyed: proofs, project }), ...(chat.temporary ? { temporary: true } : {}),
      ...(several ? { several: several.map((one) => ({ model_id: one.modelId, label: one.label, reasoning_effort: one.effortId })) } : {}),
      // The page that sees this answer end has consens check it.
      ...(check?.source === "consens" && !several ? { check: "consens" } : {}),
      ...(theirs ? { chosen: theirs } : {}),
      // Why this plan answers, where the app chose it (balancer.mjs).
      ...(balance ? { balance } : {}),
      ...(dictated ? { dictated: true } : {}),
      ...(answers ? { answers } : {}),
      ...(planned ? { planned: { task: planned.task, due: planned.due } } : {}),
      ...(fixing ? { fixing: { number: fixing.number, tried: fixing.tried } } : {}),
      ...(letters ? { letters: letters.map(({ id: letter }) => letter), from_chats: letters.map(({ from, kind, text, answer = text }) => sender(from, { kind, text: shownOf(answer, Math.floor(LETTERS_SHOWN / letters.length)) })) } : {}),
    };
    const turn = {
      schema_version: 1, id: turnId(chatId, request), chat_id: chatId, provider, position, status: "pending", question,
      mode: "Agent", execution_mode: "agent", deep_search: false, selected_models: several ? several.map((one) => one.modelId) : [modelId], consensus_model: modelId,
      created_at: now, updated_at: now, client_request_id: request, assistant_response: "", agent_settings: settings, agent_activity: [],
      agent_reasoning_truncated: false,
      // From the first moment on the disk: cut off again while it still waits in line, it is still the work of the one before.
      ...(resume ? { resumed: true } : {}),
      // The same question once more after a limit: its model never had it.
      ...(later?.round && !resume ? { repeats: true } : {}),
      // The program may stop while copying, waiting in line or opening a provider.
      // Only dispatch admits the question and its files to later prompts.
      ...(several || provider !== "consens" ? { withheld: true } : {}),
      // A helper that goes on: the page says whose words these are.
      ...(askedBy ? { asked_by: askedBy } : {}),
      ...(askedNoteId ? { asked_note_id: askedNoteId } : {}),
      // Ends with the answer. If this program dies first, the next one tells consens that it is over.
      ...(named.length || images || memory || consensChats || cloud ? { named: true } : {}),
      ...(files.length ? { attachments: files.map(({ id, name, mime, size }) => ({ name, mime, size, id })) } : {}),
    };
    this.store.saveTurn(turn);
    this.taken(chatId);
    this.suggesting?.drop(chatId);
    if (!parent && !unprompted) {
      this.later?.drop(chatId);
      this.fixer?.spoken(chatId);
    }
    const { fresh: _fresh, lent: _lent, ...known } = chat;
    chat = {
      ...known, ...(this.coordination?.counted(chat, { letters, goesOn: Boolean(later?.round || fixing), resume, question })), ...(parent || unprompted ? {} : this.coordination?.spoken(chat, resume)), ...(parent || unprompted || several || chat.side_of ? {} : { check: check ? later?.check : undefined }), ...(lent ? { lent } : {}), guide: keeps(chat, guide), archived_at: unprompted ? chat.archived_at ?? null : null, ...(apart ? { apart } : {}), ...(apart && base ? { base } : {}), ...(chat.folder && !chat.folder_at ? { proves: chat.proves ?? chat.turn_count } : {}), project, ...(proofs ? { keyed: true } : {}), signed: signed && (!chat.turn_count || chat.signed === true), title: chat.title || deriveTitle(question), query: question.slice(0, LISTED_QUESTION).toWellFormed(), updated_at: now, turn_count: position, turns: [...chat.turns, turn.id], running: position,
      model_label: label, balance: balance || undefined, attachment_count: files.length, provider: chat.answered ? chat.provider : provider,
      // An answer nobody has read yet stays that. One that goes on is no answer of its own.
      unseen: unprompted && !later?.round ? chat.unseen ?? null : null,
    };
    this.store.save(chat);
    // The pages show for which order it works now.
    if (chat.coordinates || settles) this.tasks.listed(chatId);
    if (settles && wasOpen && !openIn(chat).length) this.news.settled(chatId);
    // The person's own message can take something away as well.
    if (!parent && !unprompted) this.within(chatId);
    const live = this.live.open(chatId, request);
    const writer = new Writer({ turn, record: (type, data, instead) => { live.record(type, data, instead); if (type === "activity" && !instead) this.step(run, data); } });
    signedIn ??= parent?.run.verified || parent?.run.signedIn || this.gate.providers.now();
    const run = { chat: chatId, request, turn, live, writer, provider, model, effort, timezone, place, device, reads: [], at: parent ? parent.run.at : agreed ? agreed.folder_at : place.path ? identityOf(place.path) : "", folder: "", lies: "", session: null, stopping: "", notes: new Map(), startedAt: Date.now(), heard: Date.now(), queued: true, parent, several, calls: 0, helpers: [], waits: new Set(), helping: 0, named, images, memory, consensChats, cloud, check: several ? null : check, signedIn, side: Boolean(chat.side_of), later, planned, fixing, letters, unprompted, schedules, raises, suggests, agreed, pledged, page: position === 1 ? page : null, asked: asked?.told };
    // Whoever does the work of a run that has no provider program of its own here.
    run.apart = several ? this.several : provider === "consens" ? this.consens : null;
    run.coordinator = Boolean(chat.coordinates && !unprompted && !parent && !several);
    // Reserve the destination as soon as the run leaves the queue, before drive's first await.
    // Copying only reads the source. A chat with a pending copy never starts work in the original.
    if (!run.apart && !run.side && place.path && !chat.coordinates) {
      run.target = parent ? (parent.one.own ? chat.folder : parent.run.folder)
        : chat.twin?.folder || (chat.apart ? "" : place.path);
    }
    // The words of a helper go to the model that asked it, which can name the same files itself.
    if (!run.apart && !run.side && (!parent || parent.one.own)) {
      writer.pictures = new Shown({
        store: this.store, chat: chatId, turn, about: () => this.looksIn(run), arrived: (file) => { if (!run.over) writer.arrived(file); }, log: this.log,
      });
    }
    // A conditional order signs for the folder alone. Neither a later
    // Full auto switch nor a chat's standing permissions can widen it.
    run.fixedPermissions = Boolean(planned?.order?.source || parent?.run.fixedPermissions);
    run.tamed = Boolean(tamed || parent?.run.tamed);
    const grantedHere = {};
    run.readOnly = parent?.one.helper.read_only === true;
    run.holds = new Holds({
      readOnly: run.readOnly, locked: () => this.rights(run).locked,
      signed: proofs, show: (hold, event) => this.showHold(run, hold, event), onChange: () => this.held(run),
      where: () => { const { copy, twin, moved } = this.owner(chatId) || {}; return copy || twin ? "copy" : moved ? "back" : "project"; },
      remembered: () => run.fixedPermissions || run.tamed ? grantedHere : this.allowed(chatId),
      remember: (more) => {
        if (run.fixedPermissions || run.tamed) return Object.assign(grantedHere, more);
        const now = this.store.get(chatId);
        if (now) this.store.keep({ ...now, allowed: { ...this.allowed(chatId), ...more, connection: this.access.device } });
      },
      free: () => this.freeIn(run),
      offers: () => !this.rests && place.access !== "own" && !run.fixedPermissions && !run.tamed && this.owner(chatId)?.signed === true && !this.heardMemory(run),
    });
    pausable(run, (reason) => this.stop(chatId, request, reason), (until) => this.standStill(run, until));
    run.halted = new Promise((resolve) => { run.halt = resolve; });
    run.work = () => (run.apart || this).drive(run).catch(async (error) => {
      this.log("run_failed", { chat: chatId, error: error?.code || error?.name });
      await this.compared(run);
      this.end(run, { k: "failed", code: run.stopping || (noSpace(error) ? "disk_full" : error?.code) });
    });
    if (resume) this.helpers.adopt(run);
    this.running.set(chatId, run);
    writer.accepted();
    if (!parent || check) this.after?.begun(run);
    if (!parent) this.letters?.begun(run);
    if (run.apart) this.begin(run);
    this.next();
    this.told(run);
    return live;
  }

  /** The state of a task changed: it began, went in line or ended. A helper is part of the task it helps. */
  told(run) {
    this.tasks.changed(run.parent?.run.chat || run.chat);
    this.onChange();
  }

  /** What the overview says about a run between its beginning and its end. */
  step(run, item) {
    const answer = run.parent?.run || run;
    if (answer.changing && run.folder === answer.folder && editsFile(item) && item.status === "succeeded") this.changes.written(answer.changing, pathsOf(item));
    const step = stepOf(item);
    if (!step || run.over) return;
    run.step = step;
    run.said = saidIn(item) || run.said;
    if (run.parent) this.helpers.stepped(run);
    else this.tasks.changed(run.chat, false);
  }

  /**
   * Lets in whoever is next in line, as long as there is room. Questions on the
   * side need none. Helpers go first of the others: a task that has begun waits
   * for them. That holds for as many of an answer as it has without a wish; the
   * others come behind what the person asked elsewhere.
   */
  next() {
    if (this.shut) return;
    const line = [...this.running.values()].filter((run) => run.queued);
    const place = ({ side, parent }) => (side ? 0 : !parent ? 2 : parent.one.own || parent.one.number <= MOST_HELPERS ? 1 : 3);
    for (const run of line.sort((a, b) => place(a) - place(b))) {
      // A helper of an answer that stands still begins once that goes on.
      if (run.over || !run.queued || run.parent?.run.paused) continue;
      if (this.folderBusy(run)) {
        this.waitingFor(run, "folder");
        continue;
      }
      const { active, busy } = this;
      // It is asked while others work, so it takes no place and has a limit of its own, as a review.
      if (run.side) {
        if ([...this.running.values()].filter((one) => one.side && !one.queued).length >= this.slots.auxiliary) continue;
      } else if (!this.slots.takes(run.provider, busy.filter((one) => one.provider === run.provider).length)) continue;
      const full = !run.side && !this.slots.left(busy.length, active.length - busy.length);
      run.ahead = full && !this.asked(run) && this.attended(run);
      if (full && !this.asked(run) && !run.ahead) continue;
      // What is kept ready for later in other chats makes room for it.
      if (run.ahead) for (const chat of [...this.ready.keys()]) if (chat !== run.chat) this.closeReady(chat);
      // The line can be long; what was true when the question came may not be any more.
      const refusal = run.planned ? this.plans.refusal(run.planned.order) : this.refused(run.provider, run.turn.agent_settings.model);
      if (refusal) this.end(run, { k: "failed", code: refusal });
      else this.begin(run);
    }
    if (!this.slots.stale) {
      const { active, busy } = this;
      const reason = this.slots.reason(busy.length, active.length - busy.length);
      for (const run of this.running.values()) {
        if (!run.queued || this.folderBusy(run)) continue;
        // One that waits for its provider would wait with all the memory of the world.
        run.providerFull = !run.side && !this.slots.takes(run.provider, busy.filter((one) => one.provider === run.provider).length);
        this.waitingFor(run, run.side || run.providerFull ? "" : reason);
      }
      // A program kept ready for later gives way to a question that is here now.
      if (this.running.size > active.length && reason === "memory") this.closeWarm();
    }
    this.lookAgain();
  }

  waitingFor(run, short) {
    if (run.short === short) return;
    this.spared(run);
    if (short === "easy") run.sparedAt = Date.now();
    run.short = short;
    run.writer.queued(short);
    this.tasks.changed(run.parent?.run.chat || run.chat);
  }

  /** Adds up how long `run` stands in line to spare the computer (easy.mjs). Once it leaves the line, that was one wait. */
  spared(run, leaves = false) {
    if (run.sparedAt) run.spared = (run.spared || 0) + Date.now() - run.sparedAt;
    run.sparedAt = 0;
    if (!leaves || !run.spared) return;
    this.easy?.waited(run.spared);
    run.spared = 0;
  }

  /** The person let it, or the answer it helps, begin although it would wait. */
  asked(run) { return Boolean(run.anyway || run.parent?.run.anyway); }

  /**
   * Whether somebody sits in front of it while only memory is short. One such
   * question at a time begins all the same: one program more weighs less than a
   * silent minute after a short question. Not once the computer is about to
   * stand still. In easy mode the person must still be able to direct their
   * tasks. Only the coordinator can take one extra place, and only if the
   * switch alone is holding it back. Its tasks and automatic reports wait.
   */
  attended(run) {
    const { active, busy, slots } = this;
    if (run.parent || run.unprompted || run.several || slots.strain.level > 1 || busy.some((one) => one.ahead)) return false;
    if (slots.easy) return run.coordinator === true && !slots.strain.level && slots.reason(busy.length, active.length - busy.length) === "easy";
    return slots.reason(busy.length, active.length - busy.length) === "memory";
  }

  /** The person does not want to wait for memory, or not this once to spare the computer. Returns whether there is such a question; one that has begun meanwhile is none to complain about. */
  beginAnyway(chatId, request) {
    const run = this.of(chatId).find((one) => one.request === request);
    if (!run || run.stopping) return false;
    if (!run.queued) return true;
    if (run.short !== "easy" && run.short !== "memory") return false;
    run.anyway = true;
    this.next();
    return true;
  }

  /** Room can appear without anything here ending: the person closes a program or the provider recovers. */
  lookAgain() {
    if (this.looking || ![...this.running.values()].some((run) => run.queued)) return;
    this.looking = setTimeout(async () => {
      await this.slots.look();
      this.looking = null;
      this.next();
    }, this.slots.stale ? 0 : LOOK_AGAIN);
    this.looking.unref();
  }

  /**
   * A review (review.mjs) begins at once and never stands in line: nobody would
   * know for how long. It takes no place among the answers either, so that no
   * question of the person's waits for one. What memory it holds is seen by the
   * next look at the computer.
   */
  launch(key, run) {
    this.running.set(key, run);
    this.onChange();
    run.finished = run.work();
  }

  /** Every answer begins here: `run.work` does it and ends it. */
  begin(run) {
    run.queued = false;
    run.short = "";
    this.spared(run, true);
    run.startedAt = Date.now();
    const pending = [...run.notes].filter(([, note]) => note.letter);
    if (run.letters || pending.length) {
      run.turn.agent_wait_seconds = Math.max(0, run.startedAt - Date.parse(run.turn.created_at)) / 1000;
      for (const { id } of run.letters || []) this.letters?.receipt(id, "started_at");
      for (const [id] of pending) this.letters?.receipt(id, "started_at");
    }
    this.onBegin?.();
    run.heard = run.startedAt;
    if (!run.apart) this.slots.started();
    if (run.parent) this.helpers.began(run);
    this.told(run);
    run.finished = run.work();
  }

  async drive(run) {
    run.release = this.awake();
    const every = Math.min(SAVE_EVERY, this.silence);
    let last = 0;
    let quiet = 0;
    const saving = setInterval(() => {
      this.keep(run);
      if (run.holds.open || run.paused) {
        quiet = 0;
        return;
      }
      // Counted in rounds, not read from the clock: a computer that slept has heard nothing either.
      const heard = Math.max(run.heard, run.session?.heard || 0);
      // Whoever waits for helpers has nothing to say; each of them is watched on its own.
      quiet = heard === last && !run.helping && !run.settingUp && !run.session?.atWork ? quiet + every : 0;
      last = heard;
      if (quiet >= this.silence) this.stop(run.chat, run.request, "provider_error");
    }, every).unref();
    try {
      const { turn, place, parent } = run;
      // It may have waited in line, and another folder can stand there by now.
      this.intact(run);
      const refused = parent ? "" : await this.parted(run);
      if (refused === "copy_large" && !run.stopping && !run.over && !this.store.get(run.chat).apart) return this.backInLine(run);
      if (refused || run.stopping || run.over) return this.end(run, { k: "failed", code: run.stopping || refused || "interrupted" });
      // A helper works where the answer does that it helps now, also when it began in one before.
      const folder = run.side ? privateDir(this.store.path(run.chat, "desk")) : parent && !parent.one.own ? parent.run.folder : this.folder(run.chat);
      // The empty one of a question on the side holds nothing that could be lost or changed.
      run.folder = run.side ? "" : folder;
      run.lies = folder === place.path ? run.at : identityOf(folder);
      this.intact(run);
      if (run.folder) await this.undo.quiet(run.folder);
      run.setup = await this.setUp(run, folder);
      if (run.stopping || run.over) return this.end(run, { k: "failed", code: run.stopping || "interrupted" });
      // The project says that nothing works there without it.
      if (run.setup?.stops) return this.end(run, { k: "failed", code: "setup_failed" });
      run.missing = await this.missing(run);
      const looks = Coordination.folder(this.store.get(run.chat), place);
      run.reads = [...run.missing?.folders || [], ...(looks ? [looks] : [])];
      if (run.missing && !parent) await this.kept.before(run.chat, turn, run.missing);
      run.clashes = parent || run.side ? null : await this.projects.clashes(run.chat).catch((error) => { this.log("compare_failed", { chat: run.chat, error: error.code || error.name }); return null; });
      if (run.clashes) run.reads = [...run.reads, run.clashes.folder];
      if (run.stopping || run.over) return this.end(run, { k: "failed", code: run.stopping || "interrupted" });
      this.intact(run);
      let result = await this.ask(run, folder);
      // Once this program closes, the chat may already be another one's to write.
      if (run.over) return undefined;
      // The provider no longer has its own record of this chat. Nothing ran, so the history here takes its place.
      if (result.code === "session_lost" && !run.stopping) {
        // A withdrawal must still reach the replacement before it sends.
        this.dispatch(run, 0);
        this.discard(run.entry);
        run.entry = null;
        result = await this.ask(run, folder);
      }
      // The provider's record no longer fits its model and could not be shortened, so every further question would end the same way. Nothing came of this one yet: the history here takes the record's place.
      if (result.code === "too_large" && run.recorded && run.entry && !run.stopping && !run.came) {
        this.log("record_too_large", { chat: run.chat, provider: run.provider });
        this.remember(run.chat, run.provider, null);
        this.discard(run.entry);
        run.entry = null;
        // The new record is written down at its first sign of work, like any other.
        run.begun = false;
        run.turn.begun = false;
        this.dispatch(run, 0);
        result = await this.ask(run, folder);
      }
      result = await afterPauses(run, result, { close: () => this.discard(run.entry), again: (words) => this.ask(run, folder, [words, this.helpers.standing(run)].filter(Boolean).join("\n\n")) });
      if (run.over) return undefined;
      this.heard(run, result);
      if (result.k === "done" && result.text && !run.stopping && !run.turn.assistant_response) run.writer.text(result.text);
      // What lies in another folder by now is not the answer's.
      if (run.before && this.stands(run)) this.collect(run, folder, run.before);
      await this.compared(run);
      if (run.missing && !parent) await this.projects.arrived(run.missing, result.k === "done" && !run.stopping ? this.worked(run) : null).catch((error) => this.log("compare_failed", { chat: run.chat, error: error.code || error.name }));
      if (run.clashes && result.k === "done" && !run.stopping) await this.projects.merged(run.chat, turn.id, run.clashes, this.worked(run)).catch((error) => this.log("compare_failed", { chat: run.chat, error: error.code || error.name }));
      if (result.k === "done" && !run.stopping && !run.over && !parent && !run.side && !run.several && !run.readOnly) {
        await combine(this, run).catch(error => this.log("compare_failed", { chat: run.chat, error: error.code || error.name }));
      }
      return this.end(run, run.stopping ? { ...result, k: "failed", code: run.stopping } : result);
    } finally {
      clearInterval(saving);
      run.release();
    }
  }

  /** Its project does not fit into the copy it was to have while somebody else works there. Nobody asked for that copy, so the question waits for the folder as any other does. Nothing of it was sent yet. */
  backInLine(run) {
    run.turn.agent_settings.project = publicProject(this.store.get(run.chat));
    run.target = run.place.path;
    run.queued = true;
    run.short = undefined;
    this.tasks.listed(run.chat);
    // First `drive` gives back what it holds: it can begin again at once.
    queueMicrotask(() => {
      if (run.over) return;
      this.next();
      this.told(run);
    });
  }

  /** Keep this with the answer even after the intermediate steps are folded away. */
  copyNotice(run, project, answers = false) {
    if (!this.projects.gitted(project)) return;
    run.writer.activity("project-copy", "note", "progress", {
      told: true, noted_at: new Date().toISOString(), text: say(answers ? "copy.answers" : "copy.branch", this.known.value.language),
    });
  }

  /** Makes the copy this chat is to work in, if it has none yet (projects.mjs). Resolves to why there is none, or to "". */
  async parted(run) {
    const { apart, twin, replacedThrough } = this.store.get(run.chat);
    if (run.side || !run.place.path) return "";
    // A single answer checks in folder(); several copy directly from Projects.where.
    if (twin) {
      if (run.several && !this.projects.there(run.chat)) return "folder_gone";
      if (!twin.tree && replacedThrough === run.turn.position - 1) this.copyNotice(run, run.place.path);
      await this.checkProject(run, twin);
      return "";
    }
    if (!apart) return run.turn.agent_settings.project.copy ? "copy_incomplete" : "";
    if (run.unprompted && !run.later?.round && run.letters?.[0].kind !== "task" && !this.store.get(run.chat).resume) return "copy_incomplete";
    // Until everything is copied nobody may put the project back to how it was.
    run.folder = run.place.path;
    await this.undo.quiet(run.folder);
    // A scan of old copies can take longer than the answer. It must not
    // hold the source folder or delay admission.
    if (apart === "automatic" && this.projects.full === "copies_full") void this.coordination?.room();
    const made = this.projects.part(run.chat, () => Boolean(run.stopping || run.over));
    const code = await Promise.race([made, run.halted.then(() => "cancelled")]);
    run.folder = "";
    if (!code) {
      this.closeWarm(run.chat);
      const copy = this.store.get(run.chat)?.twin;
      if (copy && !copy.tree) this.copyNotice(run, run.place.path);
    }
    return code;
  }

  /**
   * Does in a new worktree what the project wants done there (setup.mjs), and
   * resolves to what the model hears of it, or to null. Only a person who just
   * wrote is asked: a task or one of several answers goes without it unless it
   * was allowed for the project.
   */
  async setUp(run, folder) {
    const chat = this.store.get(run.chat), copy = chat?.copy || chat?.twin?.id, { copies } = this.projects;
    if (!this.setups || run.side || run.readOnly || !copy || !run.place.path || (run.parent && !run.parent.one.own)) return null;
    let found = this.setups.of(copy);
    if (!found) {
      const fresh = copies.fresh(copy);
      if (!fresh) return null;
      if (fresh.begun) {
        copies.fresh(copy, { done: true });
        return { state: "interrupted", command: fresh.begun.command };
      }
      const project = copies.origin(copy), script = setupOf(project);
      if (!script) {
        copies.fresh(copy, { done: true });
        return null;
      }
      const { command } = script, wish = { command, why: "", folder: path.basename(project), setup: { always: () => this.setups.remember(project, command) } };
      const known = !run.fixedPermissions && !run.tamed && this.setups.known(project, command), asks = !run.parent && !run.unprompted;
      const said = known ? { action: "continue" } : asks ? await questioned(run, wish, run.halted) : { action: "deny" };
      if (run.stopping || run.over) return null;
      if (said.action !== "continue") {
        // One that nobody was asked about is asked about once the person writes there.
        if (asks) copies.fresh(copy, { done: true });
        return { state: "refused", command, words: said.text || "" };
      }
      const search = await this.setups.search();
      if (run.stopping || run.over || this.shut) return null;
      this.intact(run);
      const { writer } = run, step = { id: `setup-${copy}`, name: "command", command }, began = Date.now(), at = `${writer.id}:${step.id}/tool`;
      copies.fresh(copy, { begin: { command, chat: run.chat, turn: run.turn.id, step: at } });
      found = this.setups.begin(copy, { command, project, folder, search });
      writer.tool({ ...step, state: "running", ...(script.waits ? {} : { behind: true }) });
      const over = found.over.then(({ state, code, output }) => {
        // Ended with this program: the next start finds it cut off.
        if (this.shut) return;
        copies.fresh(copy, { done: true });
        const ended = { ...step, state: state === "done" ? "succeeded" : "failed", output: output.slice(-2000), ...(Number.isInteger(code) ? { exit_code: code } : {}) };
        if (!run.over) writer.tool({ ...ended, ...(script.waits ? {} : { behind: false }) });
        else this.changed(run, (turn) => { const item = turn.agent_activity?.find(({ id }) => id === at); if (item) Object.assign(item, { status: ended.state, output: ended.output, duration_ms: Date.now() - began, ...("exit_code" in ended ? { exit_code: code } : {}) }); });
      });
      if (script.waits) {
        run.settingUp = true;
        await Promise.race([over, run.halted]);
        run.settingUp = false;
        if (run.stopping) await this.setups.end(copy);
        // The next message begins all the same, and its model hears of it then.
        else if (found.state === "failed") return { stops: true };
      }
    }
    if (found.state !== "running") this.setups.entries.delete(copy);
    return { ...found, child: undefined };
  }

  /** The setup commands that were at work when this program ended: their steps say so. */
  cutSetups() {
    for (const chat of this.store.chats.values()) {
      const copy = chat.copy || chat.twin?.id, begun = copy && this.projects.copies.fresh(copy)?.begun;
      if (begun) this.changed({ over: true, chat: begun.chat, turn: { id: begun.turn } }, (turn) => { const item = turn.agent_activity?.find(({ id }) => id === begun.step); if (item?.status === "running") item.status = "cancelled"; });
    }
  }

  /** A reused copy can miss changes even when there is nothing to bring over. Only the model hears of it (copyNote): it compares, the person can do nothing about it. */
  async checkProject(run, twin) {
    try {
      const copy = this.projects.copies.get(twin.id);
      const may = () => {
        const current = this.store.get(run.chat)?.twin;
        return current?.id === copy.id && current.folder === copy.folder && current.at === copy.made
          && copy.project === run.place.path && this.may(run);
      };
      run.copyStatus = await this.projects.copies.projectChange(copy, may);
    } catch (error) {
      this.log("compare_failed", { chat: run.chat, error: error.code || error.name });
      run.copyStatus = "unchecked";
    }
  }

  /** What the answer changed in its folder, for the turn. */
  async compared(run) {
    // File collection can finish after Stop. Keep receipts before the
    // folder comparison, with the stop marker still in place.
    if (!run.over && run.turn.stopped && run.stopSaved !== run.live.seq) this.saveNow(run);
    if (!run.changing || run.over) return;
    let edited = [];
    try {
      edited = [...this.edited(run)];
    } catch (error) {
      this.log("compare_failed", { chat: run.chat, error: error.code || error.name });
    }
    const changes = await this.changes.finish(run.changing, edited, { ...this.shared(run), commands: this.ran(run) }, run.placed,
      (found) => { if (!this.shut) this.changed(run, (turn) => { turn.changes ||= found; }); });
    if (changes) run.turn.changes = changes;
  }

  /** Even a stopped or unfinished tool may already have written. Its name can rule out sole authorship, never establish it. */
  shared(run) {
    const shared = new Set(), hidden = new Set(), parallel = run.others?.size ? [] : null;
    for (const other of run.others || []) {
      for (const step of this.changeSteps(other)) {
        if (editsFile(step)) {
          // An incomplete list cannot rule out interference. Parallel commands already need independent proof.
          if (ambiguous(step)) return { shared: this.edited(run), parallel };
          for (const name of reportedPaths(step)) {
            if (!name) continue;
            // Outside a child chat's folder can still be inside ours. Only the basename survives.
            if (name.startsWith("…/")) {
              if (other.folder.startsWith(run.folder + path.sep)) hidden.add(folded(path.basename(name)));
            } else shared.add(path.relative(run.folder, path.resolve(other.folder, name)));
          }
        }
        if (step.name === TOOLS.command && step.command) {
          // The omitted tail may name any file, just like an incomplete list of edits.
          if (step.command.length > TOOL_FIELD_LIMIT) return { shared: this.edited(run), parallel };
          parallel.push({ text: String(step.command), folder: step.cwd || other.folder });
        }
      }
    }
    if (hidden.size) {
      for (const name of this.edited(run)) if (hidden.has(folded(path.basename(name)))) shared.add(name);
    }
    return { shared, parallel };
  }

  // An omitted command or write still counts when deciding whether either answer may undo a file.
  changeSteps(run) {
    return this.stepsOf(run.turn, run.writer);
  }

  /** The commands of an answer and when each ran, as evidence for what they changed (whose.mjs). What the project's setup command made is none of the AI's work. */
  ran(run) {
    return this.changeSteps(run).filter(({ id, name, command, started_at }) => !/:setup-[^/]*\/tool$/.test(id) && name === TOOLS.command && command && command.length <= TOOL_FIELD_LIMIT && started_at).map(({ command, started_at, duration_ms, cwd }) => {
      const from = Date.parse(started_at);
      return { text: String(command), folder: cwd, from, to: Number.isFinite(duration_ms) ? from + duration_ms : Date.now() };
    });
  }

  /** The copy, a place in the queue, a sign-in and a person who is asked all take time. Afterwards the folder or one it may read can be another one, and the right to it or the device gone. */
  intact(run) {
    const { reading = [] } = run;
    if (!this.rightful(run)) throw Object.assign(new Error("access"), { code: "cancelled" });
    if (!this.stands(run) || !reading.every((dir) => this.reads(run, dir))) throw Object.assign(new Error("folder"), { code: "folder_gone" });
  }

  /** The folder a run works in is still the one it began in. `at` is which one the person chose, `lies` the one the work is done in: that can be a copy of it. */
  stands({ place, at, folder, lies }) {
    const chosen = !place.path || (this.access.intact(place) && sameFolder(at, identityOf(place.path)));
    return Boolean(chosen) && (!folder || folder === place.path || (this.made(folder) && sameFolder(lies, identityOf(folder))));
  }

  /** The same as a question. */
  may(run) {
    try {
      this.intact(run);
      return !run.stopping && !run.over;
    } catch {
      return false;
    }
  }

  showHold(run, hold, { id, state, ...more }) {
    run.live.record("hold", hold ? { type: "hold", hold } : { type: "hold", hold: null, id, decision: state });
    run.writer.hold(id || hold.id, { state, ...more });
  }

  /** While a person is asked, the computer may sleep, nothing counts as silence and somebody else has the place. */
  held(run) {
    run.heard = Date.now();
    if (run.over) return;
    run.watch?.rest(Boolean(run.holds.open));
    run.release?.();
    if (run.holds.open) run.release = () => {};
    else {
      run.decidedAt = Date.now();
      run.release = this.awake();
    }
    this.keep(run);
    if (run.parent) this.helpers.asks(run);
    this.news.asks(run);
    this.told(run);
    this.next();
  }

  /** The same of one whose question stands at consens (consens_helpers.mjs `waits`): nothing here waits for it. */
  waitsElsewhere(run) {
    if (run.over) return;
    this.helpers.asks(run);
    this.news.asks(run);
    this.told(run);
  }

  /** A reviewer stopped the work of an answer, and its helpers are part of that. They go on with it: `until` resolves to null when it ends instead. */
  standStill(run, until) {
    this.helpers.leave(run);
    for (const child of [...this.running.values()]) {
      // One at consens reads the web there and does nothing on this computer.
      if (child.parent?.run !== run || child.apart || child.queued) continue;
      child.rest(until);
      child.release?.();
      child.release = () => {};
      until.then(() => {
        if (child.over) return;
        child.heard = Date.now();
        child.release();
        child.release = this.awake();
      });
    }
    // Nobody waits in their places, and once it goes on there may be room for those that never began.
    this.next();
    until.then(() => this.next());
  }

  /** A person's answer to an open question: "" when it counts, else why not (holds.mjs), or "gone". */
  decide(chatId, request, id, answer) {
    const run = this.running.get(chatId);
    if (!run?.holds || run.request !== request || run.stopping) return "gone";
    // The same click again, because its first answer got lost on the way.
    const { action, choice, choices, text } = answer;
    const said = JSON.stringify([id, action, choice, choices, action === "steer" ? text : undefined]);
    if (run.decided === said) return "";
    const { hold } = run.holds;
    const wrong = run.holds.decide(id, answer);
    if (!wrong) {
      run.decided = said;
      this.coordination.decided(chatId, hold, answer);
    }
    return wrong;
  }

  /** What a chat may do right now, for something the person asks of it beside its answers. What it lost already is nothing to hold it to. */
  groundOf(chatId) {
    const project = publicProject(this.owner(chatId));
    const place = this.access.still(project) ? { ...project, path: project.access === "own" ? "" : this.access.path(project.id) } : { ...project, access: "own", path: "" };
    return groundNow({ chat: chatId, place });
  }

  /** Whether what works for this chat still has the right it began with: from the computer, and from the chat itself. `used`: which of the person's own skills and servers it has. */
  rightful({ chat, place, device, used, letters }) {
    if (letters?.some(letter => !this.letters.permitted(letter))) return false;
    const owner = this.owner(chat);
    const { id, access } = publicProject(owner);
    if (place.path && (owner?.started_by || owner?.isolated) && !owner.twin && !owner.apart && (owner.isolated || !this.projects.direct(owner))) return false;
    return this.access.still({ ...place, device, used }) && place.id === id && !above(place.access, access);
  }

  /** Why this answer, its check or a waiting program has to end, "" while it may go on. Without a folder it has not begun yet, or has nothing to do with one. */
  lost(run) {
    if (!run.folder) return this.rightful(run) ? "" : "cancelled";
    try {
      this.intact(run);
      return "";
    } catch (error) {
      return error.code;
    }
  }

  /** `allowed` of a chat with Full auto on, switched on by the browser `device`. */
  withAuto(allowed, device, follow = false) {
    const { follow: _follow, auto: _auto, rests: _rests, ...rest } = allowed?.connection === this.access.device ? allowed : {};
    // Older programs only understand an explicit grant. A default is never one.
    return { ...rest, [follow ? "follow" : "auto"]: { device, consent: 2, at: Date.now() }, connection: this.access.device };
  }

  /**
   * Whether the person switched on Full auto for this chat, or for the one it
   * helps: nobody is asked for a command or an address then. The provider
   * program goes on asking and gets its yes from here (holds.mjs `known`), so
   * switched off it holds for the very next step. It ends with the right to the
   * folder and with the browser that switched it on. `resting`: what only rests
   * counts as well (`rest`).
   */
  auto(chatId, resting = false) {
    const chat = this.owner(chatId);
    if (!chat || chat.autoOff || (this.rests && !resting) || publicProject(chat).access === "own") return false;
    const allowed = this.allowed(chat.id), { auto, follow } = (resting && allowed.rests) || allowed;
    const grant = auto || (this.access.fullAuto && follow);
    return grant?.consent === 2 && Boolean(grant.device) && this.access.still({ ...publicProject(chat), device: grant.device });
  }

  /**
   * An answer in a chat of its own was told the saved memory, which comes over
   * the line. Where commands then run with the person's rights, whoever has the
   * account could give one that way, so this answer goes on asking. The next one
   * has no memory: from Full auto on the chat is `keyed`.
   */
  heardMemory({ entry, place }) { return place?.access === "own" && entry?.memory === true; }

  /** `device` is the browser whose signature it was. Everything said in this chat so far had one, or api.mjs would have refused. */
  setAuto(chatId, on, device = "", explicit = true) {
    const chat = this.store.get(chatId);
    const changed = ({ auto, follow, rests, ...rest } = {}) => (on ? this.withAuto(rest, device) : rest);
    if (explicit || chat.allowed || chat.lent?.allowed) {
      // An answer that began by itself with less gives back what the chat had before (`ended`).
      this.store.save({ ...chat, ...(explicit ? { autoOff: !on } : {}), ...(on ? { keyed: true } : {}), allowed: changed(chat.allowed), ...(chat.lent ? { lent: { ...chat.lent, allowed: changed(chat.lent.allowed) } } : {}) });
    }
    this.switched(chatId, on);
  }

  /** What works in this chat hears of it with its next step. */
  switched(chatId, on) {
    for (const run of this.running.values()) {
      if (!run.holds || this.owner(run.chat)?.id !== chatId) continue;
      // A provider opened with whole-computer access bypasses the callback. End it before the next step.
      if (!on && run.place.access === "all" && !this.owner(run.chat)?.coordinates) this.stop(run.chat, run.request);
      if (on) run.holds.signed = true;
      run.seat?.screen.page?.forget({ refused: on });
      if (on) run.holds.settle();
    }
    this.tasks.listed(chatId);
    if (!on) { this.closeWarm(chatId); this.tasks.hosting?.stopFree(chatId); this.within(chatId); }
  }

  /**
   * A server of before (app.mjs `welcome`) brings pages that neither show Full Auto as it holds here nor can ask for
   * it. Nobody has it while it is there. What the person confirmed is kept in its chat and holds again with the next
   * server that knows it.
   */
  rest(rests) {
    this.rests = rests;
    const laid = (allowed) => {
      const { auto, follow, rests: kept, ...rest } = allowed || {};
      if (rests ? !auto && !follow : !kept) return allowed;
      return { ...rest, ...(rests ? { rests: { auto, follow } } : kept) };
    };
    const changed = [...this.store.chats.values()].filter(({ allowed, lent }) => laid(allowed) !== allowed || laid(lent?.allowed) !== lent?.allowed);
    // First all of them, or a task would lose for good what only rests in the chat it is from (`within`).
    for (const chat of changed) {
      try {
        this.store.save({ ...chat, allowed: laid(chat.allowed), ...(chat.lent ? { lent: { ...chat.lent, allowed: laid(chat.lent.allowed) } } : {}) });
      } catch (error) {
        // `auto` says no all the same, and the next server tries again.
        this.log("rest_failed", { chat: chat.id, error: error.code || error.name });
      }
    }
    for (const { id } of changed) rests ? this.switched(id, false) : this.tasks.listed(id);
    if (rests) this.closeWarm();
    else this.endAuto();
  }

  /** What this chat began (coordinate.mjs) never may do more than the person gave this one, neither now nor once an answer gives back what it had only borrowed less of. */
  within(chatId) {
    const given = (id) => { const chat = this.store.get(id); return { ...chat, ...chat.lent }; };
    const main = given(chatId), has = ({ allowed }) => Boolean(allowed?.auto || allowed?.follow || allowed?.rests);
    this.coordination?.follow(chatId, (id) => {
      const { access } = publicProject(main), levels = [this.store.get(id), given(id)].map((chat) => publicProject(chat).access);
      if (levels.some((level) => above(level, access))) this.lower(id, access);
      else if (!has(main) && has(given(id))) this.setAuto(id, false, "", Boolean(main.autoOff));
    });
  }

  /** Whether this answer has Full auto to hand on. A conditional order has none, whatever its chat has. */
  freeIn(run) { return !run.fixedPermissions && !run.tamed && !run.readOnly && !this.heardMemory(run) && this.auto(run.chat); }

  /** Stays in its copy or its own folder with everything but its commands, and its messages in the project (letters.mjs). */
  confined(id) {
    const owner = this.owner(id);
    return Boolean(owner?.coordinates || owner?.isolated || (owner?.started_by && (owner.twin || owner.apart || !this.projects.direct(owner))));
  }

  /** The place records the ceiling the person chose. Only this decision may open a provider or a service. */
  rights(run) {
    const { place, chat, readOnly } = run;
    const confined = this.confined(chat);
    const auto = place.access !== "own" && !run.side && (run.early ? run.early.auto && run.early.signed && !this.owner(chat)?.autoOff : this.freeIn(run));
    const limited = place.access === "all" && (!auto || confined);
    const access = readOnly ? "read" : limited ? "folder" : place.access;
    return { confined, locked: confined ? this.lockOf(run, auto) : "", auto, limited, access };
  }

  /** Why what needs the person's rights is locked, as `block.` in text.mjs says it, or "". The project chat never has it, a task as any chat in a folder while Full Auto holds for it. */
  lockOf({ chat }, auto) {
    const { coordinates, lent } = this.owner(chat);
    if (coordinates) return "project";
    return auto ? "" : this.rests ? "rest" : lent?.allowed?.auto || lent?.allowed?.follow || this.auto(chat) ? "order" : "task";
  }

  /** Taken away for good where it no longer holds, so that no page goes on showing it and it does not come back with the folder. */
  endAuto() {
    for (const chat of [...this.store.chats.values()]) {
      if (!chat.allowed?.auto && !chat.allowed?.follow && !chat.allowed?.rests) continue;
      try {
        if (!this.access.connected || this.auto(chat.id, true)) continue;
      } catch {
        continue;
      }
      this.setAuto(chat.id, false, "", false);
    }
  }

  get usingFolders() { return this.usingMoreThan("own"); }

  usingMoreThan(level = "own") {
    return [...this.running.values()].some(run => !run.stopping && above(run.place?.access, level));
  }

  /** What may no longer be done ends now, and what works in a folder that is no longer there: the provider program runs with the rights it was started with. */
  enforce() {
    this.endAuto();
    for (const run of [...this.running.values()]) {
      const lost = run.place && this.lost(run);
      if (lost) this.stop(run.chat, run.request, lost);
    }
    for (const entry of [...this.ready.values()]) if (this.lost(entry)) this.closeWarm(entry.chat);
    this.after?.enforce();
  }

  /** What this chat was allowed for good. It holds for the connection it was said under and for no other. */
  allowed(chatId) {
    const { allowed } = this.store.get(chatId) || {};
    return this.access.device && allowed?.connection === this.access.device ? allowed : {};
  }

  /**
   * What an answer may read besides the folder it works in: for a folder of the
   * person's the chat's own one with its attachments, and the copies whose
   * changes it is told of (projects.mjs). Looked at anew for every answer and
   * while it runs (`intact`), and
   * only a folder this program made for one of its chats counts, never the one
   * they all lie in.
   */
  readable(run) {
    const { chat, place, reads } = run;
    if (!reads.every((dir) => this.reads(run, dir))) throw Object.assign(new Error("reads"), { code: "folder_gone" });
    const { folder } = this.owner(chat);
    // Where everything may be read nobody has to say so.
    run.shared = place.path && this.rights(run).access !== "all" ? this.projects.besides(chat, this.owner(chat).id) : [];
    return [...new Set([...(place.path && this.made(folder) ? [folder] : []), ...reads, ...run.shared])];
  }

  /** One this program made, or the project itself for a chat that works in a copy of it or beside it: the person let the chat into that. */
  reads({ chat, place, shared = [], folder }, dir) { return dir === place.path && (this.owner(chat).twin || this.owner(chat).coordinates) ? this.access.intact(place) : this.made(dir) || (shared.includes(dir) && this.projects.besides(chat, this.owner(chat).id).includes(dir) && [dir, gitOf(dir)?.common].includes(gitOf(folder)?.common)); }

  /**
   * Whether this is still the very folder this program made for one of its
   * chats. Helpers share that of their chat.
   */
  made(folder) {
    const apart = folder && [...this.store.chats.values()].find(({ twin }) => twin?.folder === folder);
    if (apart) return openWorkspace(this.files, folder, apart.twin.at);
    const chats = folder ? [...this.store.chats.values()].filter((other) => other.folder === folder) : [];
    const chat = chats.find((other) => other.folder_at) || chats.find((other) => !other.parent);
    return Boolean(chat) && (chat.folder_at ? openWorkspace(this.files, folder, chat.folder_at) : this.prove(chat));
  }

  /**
   * Writes down which folder is the one of a chat from before that was done, if
   * it can be shown. A question asked since says nothing (`proves`): another
   * folder could have come there right before it.
   */
  prove(chat) {
    let at = "";
    try {
      at = provenWorkspace(this.files, chat.folder, askedAt(this.store.path(chat.id), chat.proves));
    } catch { /* a disk that does not answer proves nothing */ }
    if (at) this.store.keep({ ...chat, folder_at: at, proves: undefined });
    return Boolean(at);
  }

  /** The same for all of them, once after the start, and in between everything else goes on. */
  async proveAll() {
    for (const { id } of [...this.store.chats.values()].filter((chat) => chat.folder && !chat.folder_at)) {
      const chat = this.store.chats.get(id);
      if (this.shut) return;
      if (chat && !chat.folder_at) this.prove(chat);
      await new Promise(setImmediate);
    }
  }

  /** A chat goes down to `access`, at once. */
  lower(chatId, access) {
    const chat = this.store.get(chatId);
    this.store.save({ ...chat, lent: undefined, project: { id: "", name: "", ...chat.project, access }, ...(keyed(chat) ? { keyed: true } : {}), allowed: undefined });
    // Its answer, and what checks or mends one that was made with more.
    for (const run of this.of(chatId)) if (run.place && above(run.place.access, access)) this.stop(chatId, run.request);
    const kept = this.ready.get(chatId);
    if (kept && above(kept.place.access, access)) this.closeWarm(chatId);
    this.within(chatId);
    this.after?.enforce();
  }

  /**
   * What the person attached comes to lie where the answer finds it, and only
   * then the folder is looked at: none of it is the answer's work. This program
   * writes nothing in a folder of the person's own, nor in a copy of one. There
   * it lies in the chat's own folder all the same. Returns how to call that place.
   */
  lay(run, folder, missed) {
    if (run.side) return "";
    const chat = this.store.get(run.chat), owner = this.owner(run.chat);
    const files = [...missed.files.filter((file) => !left(owner, file)), ...run.turn.attachments || []];
    const theirs = !chatFolder(run.place, chat);
    // What the cloud computer brings has to have a place this answer can read (cloud.mjs).
    const desk = theirs && (files.length || run.cloud) ? this.workspace(this.owner(run.chat).id) : folder;
    const news = files.filter((file) => this.put(run, desk, file));
    // Asked once more because the provider lost its record, nothing has run yet, but more of the earlier files can have come.
    if (!run.looked || news.length) {
      if (run.changing) this.changes.drop(run.changing);
      run.looked = true;
      // Whoever helps an answer or works in a copy has no list of its own: what the one changed stands with the answer, the other's stays in the copy.
      if (!run.parent && !chat.copy) run.changing = this.changes?.begin({ chat: run.chat, turn: run.turn.id, folder, workspace: !theirs });
      for (const other of this.active) {
        if (other === run || !overlap(other.folder, folder) || [run, run.parent?.run].includes(other.parent?.run || other)) continue;
        (run.others ||= new Set()).add(other);
        (other.others ||= new Set()).add(run);
      }
      // What a helper leaves in the folder comes with the answer it helps: with several at work nobody could tell whose it is.
      // In a project the person sees what changed there and not files to download.
      run.before = (run.parent && !run.parent.one.own) || theirs ? null : run.changing?.empty ? new Map() : snapshot(folder);
    }
    return desk === folder ? "the working folder" : desk;
  }

  /** Puts a file to the others, unless it lies there already, and returns whether it did. Only one that belongs to the new question must succeed. */
  put(run, desk, file) {
    if (file.placed) return false;
    // The same file asked with again, or by several models that share this place.
    const shared = run.parent?.one.own && desk !== run.folder ? run.parent.run.turn.attachments : null;
    const same = [...run.turn.attachments || [], ...shared || []].filter(({ id }) => id === file.id);
    const there = same.find(({ placed }) => placed)?.placed;
    const source = this.attached(run, file);
    if (!there && !run.turn.attachments?.includes(file) && !fs.existsSync(source)) return false;
    const name = there || placeAttachment(desk, file, source);
    for (const one of [file, ...same]) one.placed = name;
    return !there;
  }

  /** What the project lacks of the answers the person took in this chat (projects.mjs). A helper gets to know what its task says. */
  async missing(run) {
    if (run.parent && !run.parent.one.own) return null;
    try {
      return await this.projects.missing(run.parent?.run.chat || run.chat);
    } catch (error) {
      this.log("compare_failed", { chat: run.chat, error: error.code || error.name });
      return null;
    }
  }

  /** Tells of a file whether the answer or a helper of it is known to have written it: an edit names it. What a command did with a file nobody can tell. */
  worked(run) {
    const edits = this.edited(run);
    return (name) => edits.has(name);
  }

  /** Null when the undo record is sufficient. An older comparison may have credited a fragment of a name. */
  editedBy(chat, id, own = false) {
    if (this.store.get(chat)?.takes?.some((take) => take.id === id)) return null;
    const turn = this.store.findTurn(chat, id);
    if (own && turn && !this.stepsOf(turn).some(step => editsFile(step) && ambiguous(step))) return null;
    return turn ? this.edited({ turn }) : new Set();
  }

  /** The files the answer and its helpers say they edited. */
  edited({ turn }) {
    return new Set(this.stepsOf(turn).filter(({ status }) => status === "succeeded").filter(editsFile).flatMap(pathsOf));
  }

  /**
   * What an answer and its helpers did. A helper can go on several times, and
   * for another answer than the one it began with: the entries of this answer
   * say which of its rounds are its own.
   */
  stepsOf(turn, writer) {
    // What one at consens did was not done here, also where it says so in the same words (cloud.mjs).
    const rounds = (turn.agent_activity || []).flatMap(({ helpers = [] }) => helpers).filter(({ id, provider }) => id && provider !== "consens")
      .map(({ id, request }) => this.store.shown(() => this.store.findTurn(id, turnId(id, request))));
    return [turn, ...rounds].flatMap((one) => {
      const steps = one?.agent_activity || [];
      if (!writer) return steps;
      // A helper can reuse an activity id. Its saved command has no private working directory.
      const current = one === turn;
      const all = current ? [...steps, ...writer.unsaved.values()] : steps;
      if (!CATALOG[one?.provider]?.placesCommands) return all;
      return all.map(step => step.name === TOOLS.command
        ? { ...step, cwd: current ? writer.commandFolders.get(step.id) ?? null : null }
        : step);
    }).filter(({ name }) => name);
  }

  /** Where the bytes of a question's file are: with the chat the person asked in. */
  attached({ chat, parent }, file) {
    return this.store.path(parent?.one.own ? parent.run.chat : chat, "files", file.id);
  }

  /** Somebody said something in this chat or to one of its helpers without a signature. It stays on the access it has. */
  unsigned(chatId) {
    const chat = this.owner(chatId);
    if (chat?.signed) this.store.save({ ...chat, signed: false });
  }

  folder(chatId) {
    const chat = this.store.get(chatId);
    if (chat.apart && !chat.twin && this.projectOf(chat)) throw Object.assign(new Error("folder"), { code: "copy_incomplete" });
    const project = !chat.copy && this.projects.where(chat);
    if (project && chat.twin && !this.projects.there(chatId)) throw Object.assign(new Error("folder"), { code: "folder_gone" });
    if (project) return project;
    if (chat.folder && (chat.copy ? this.projects.there(chatId) : this.made(chat.folder))) return chat.folder;
    if (chat.parent || chat.copy) throw new Error("folder");
    return this.workspace(chatId);
  }

  /** The chat's own folder, which this program made, also while the chat works in one of the person's. */
  workspace(chatId) {
    const chat = this.store.get(chatId);
    if (this.made(chat.folder)) return chat.folder;
    // What a chat is about is not known before its first message (folder_name.mjs).
    const folder = createWorkspace(this.files, chat.title || (this.spares.has(chatId) ? datedName() : ""));
    // A provider's session belongs to the folder it began in. One that says so itself is asked for it (`ask`).
    this.closeWarm(chatId);
    const now = this.store.get(chatId);
    this.store.save({ ...now, folder, folder_at: identityOf(folder), proves: undefined, sessions: Object.fromEntries(Object.entries(now.sessions).filter(([, session]) => session?.origin)), past: sessionsOf(now) });
    return folder;
  }

  /** Where a provider's record of a chat belongs to: its folder. A thread that keeps its beginning (`keepsStart`) also belongs to the rules and tools it began with, and to what it was told then of the person's skills (`taught`) and of the project at consens (`guided`). `TOOLS_OF_CODEX` changes with the tools of this program: a thread that began without one never gets it. */
  origin(provider, folder, commands, taught = "", saves = false, guided = "") {
    return CATALOG[provider].keepsStart ? `${folder} ${commands}${taught && ` ${taught}`} ${TOOLS_OF_CODEX}${saves ? ` ${MEMORY_TOOL}` : ""}${guided && ` ${guided}`}` : folder;
  }

  remember(chatId, provider, session) {
    const chat = this.store.get(chatId);
    if (chat) this.store.keep({ ...chat, sessions: { ...chat.sessions, [provider]: session }, past: sessionsOf(chat) });
  }

  /** Known as soon as the provider program says so: cut off before its end, its record is there all the same. */
  began(chatId, provider, id, origin) {
    const chat = this.store.get(chatId);
    const past = chat ? sessionsOf(chat) : [];
    if (chat && !past.some((known) => known.id === id && known.origin === origin)) this.store.keep({ ...chat, past: [...past, { provider, id, origin }] });
  }

  /**
   * A thread can keep what it was told when it began (`keepsStart`). One that
   * got the person's saved memory does not go on where a chat may not have it.
   * Nor does one of which nobody wrote down whether it did. Claude Code is told
   * anew with every start, but what it was told with a question or changed
   * itself (`noted`) stands in its record as well.
   */
  recalls(provider, session) { return session.noted === true || (CATALOG[provider].keepsStart && session.memory !== false); }

  /** From here on the session's record holds something of the memory. Written down before it does, for this program may die in between. */
  carries({ chat, provider, entry }) {
    entry.memory = true;
    entry.noted = true;
    const record = this.store.get(chat)?.sessions[provider];
    if (record && record.noted !== true) this.remember(chat, provider, { ...record, memory: true, noted: true });
  }

  /** Changes what stands in the turn of an answer, also one that has just ended. */
  changed(run, change) {
    if (!run.over) {
      change(run.turn);
      this.saveNow(run);
      return;
    }
    const turn = this.store.get(run.chat) && this.store.findTurn(run.chat, run.turn.id);
    if (!turn) return;
    change(turn);
    this.saveNow({ ...run, turn });
  }

  /** Another account cannot go on with it and would pay for a record that is not its own. One from before that was written down goes on. */
  foreign(session, who) { return Boolean(session.who && who) && (session.who !== who || who === UNKNOWN); }

  /**
   * The provider program for a message: the one that is ready where it was
   * opened with everything this message needs, else a new one. Resolves to
   * `{ entry, known, … }`, with what `ask` tells it of the chat, or to how the
   * answer ends without it. `run.early`: the message is still being written.
   */
  async opened(run, folder, words = "") {
    const { chat: chatId, provider, model, effort, turn, place, readOnly } = run;
    // Beside the project it works in a folder of its own, whatever the chats it begins may do.
    const desk = Coordination.folder(this.store.get(chatId), place);
    const owner = this.owner(chatId);
    const manages = Boolean(owner.coordinates && leads(place));
    const { confined, locked, auto, limited, access } = this.rights(run);
    const [who] = await Promise.race([Promise.all([this.gate.settled(provider), access === "own" ? this.readProfile() : null]), run.halted.then(() => [])]);
    if (run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
    const strayed = this.strayed(run);
    if (strayed) return strayed;
    // A missing session can make us retry even before begin. Keep this first
    // identification for every attempt and helper, leaving other plans alone.
    if (who !== this.gate.account(provider) || (who === UNKNOWN && (run.verified || run.parent))) return this.changedLogin(run);
    const generation = this.gate.providers.generation(provider);
    run.verified ??= { ...run.signedIn, [provider]: { turns: generation, pending: false } };
    // A coordinator may never get an unconfined shell, even before selecting its project.
    const mode = run.side || readOnly ? "" : this.commands(provider, access);
    const commands = locked ? (provider === "claude" && mode === "contained" ? "confined" : "") : mode;
    // Where not even a sandbox is left, the provider program cannot ask, so nobody would hear of it.
    run.mute = Boolean(locked && locked !== "project" && mode && !commands) && locked;
    // Looked at anew for each question: what is not as it was when the person switched it on is off. One on the side works with nothing.
    // A reviewer can pause the first answer after it has found its folder.
    // Resume that same provider thread with its initial tools until the next turn.
    const extras = (words && run.initialExtras) || this.extras.chosen({ access: run.side ? "own" : access, provider, folder: place.path, id: place.id });
    if (!place.id && access === "all") run.initialExtras = extras;
    run.used = extras.used;
    const chat = this.store.get(chatId);
    const before = chat.sessions[provider];
    const may = access === "own" && !keyed(chat) && !run.early?.auto;
    const facts = this.known.value;
    // A question on the side is a temporary chat as well (beside.mjs).
    const offered = may && !run.parent && !chat.temporary ? this.memory?.offered(facts) : null;
    // As long as consens has said nothing, a thread goes on with the tools it has.
    const saves = this.known.at ? Boolean(offered) : before?.saves === true;
    const { guide } = run.side ? this.store.get(chat.side_of) || {} : this.owner(chatId);
    run.origin = this.origin(provider, folder, commands, extras.taught, saves, markOf(guide)) + (provider === "chatgpt" && desk ? " project-reader" : "");
    // One of Claude Code's without a place was made when every chat had only its own folder.
    const beside = run.side ? this.beside.read(chatId) : null;
    let known = before && (before.origin ?? (provider === "claude" && chat.folder)) === run.origin && (may || !this.recalls(provider, before)) && !this.foreign(before, who) ? before : null;
    run.home = known?.home;
    const home = this.store.path(run.home || chatId);
    // Without its record the work would begin again from the start, on files it has changed already.
    if (words && known?.begun !== turn.position) return { k: "failed", code: "interrupted" };
    let { missed, cut } = words ? { missed: { files: [], recent: [], count: 0 }, cut: "" } : this.missed(run, known);
    // Asked a second time, the provider took its time before.
    this.intact(run);
    // Nothing comes to lie in the folder of a message that is not there yet.
    const where = run.early ? "" : this.lay(run, folder, missed);
    const reads = readOnly ? [] : this.readable(run).filter(dir => dir !== folder);
    run.reading = reads;
    // Whether a reviewer's notes may reach the provider while it works is decided as its program opens.
    const hears = Boolean((run.check?.mend || run.check?.liveHints) && run.check.depth === "along");
    const suggests = provider === "claude" && Boolean(this.suggesting?.wants(run));
    // Only in a chat that began signed the person can be asked for more access (access_tool.mjs). A new one is signed with its message.
    const raise = Boolean(run.raises && !run.parent && !run.planned && !confined && (run.early ? run.early.signed : this.store.get(chatId)?.signed));
    const locates = Boolean((access === "all" || manages && place.access === "all") && !readOnly && !place.id && !run.parent && !run.unprompted && !run.side && !run.several && !desk &&
      !chat.copy && !chat.started_by && !chat.twin && !chat.apart && (run.early ? run.early.signed : chat.signed));
    const chats = run.parent || run.side ? [] : chatTools(chat, place);
    const key = JSON.stringify([chatId, provider, model, turn.agent_settings.label, effort, commands, access, auto, confined, Boolean(locked), folder, reads, may, saves, hears, who, extras.key, beside?.mark, guideText(guide), suggests, raise, locates, chats, this.questions.able(chat)]);
    let entry = this.ready.get(chatId);
    const ready = entry?.key === key && entry.generation === generation && who !== UNKNOWN && entry.session.alive && sameFolder(entry.lies, run.lies);
    if (beside) {
      // Only the program that is still there knows what was said (beside.mjs).
      known = ready ? before : null;
      missed = history(this.store, chatId, known?.seen || 0, turn.position);
      turn.agent_settings.side = { chat_id: chat.side_of, position: beside.position };
    }
    // Read the history at the same revision, before opening a provider can yield.
    const besideText = beside && !known ? beside.conversation() : "";
    if (ready && (!beside || known)) {
      clearTimeout(entry.timer);
      this.ready.delete(chatId);
      entry.suggested = "";
    } else {
      this.closeReady(chatId);
      entry = { key, who, generation, locates, chat: chatId, home, provider, place, limited, confined, locked, access, folder: run.folder, at: run.at, lies: run.lies, reading: reads, shared: run.shared, used: extras.used, tmp: "", session: null, door: null, helps: Boolean(run.parent), coordinates: manages, auto, saves, signed: run.early?.signed === true, remembers: offered && !CATALOG[provider].takesMemory ? offered.tool : null };
      const [{ memory, ...rest }, door] = await Promise.all([this.readProfile(), run.side || readOnly || (run.parent && !this.helpers.linked(run)) ? null : this.toolbox.door(entry)]);
      entry.door = door;
      if (run.stopping || run.over) {
        door?.close();
        return { k: "failed", code: run.stopping || "interrupted" };
      }
      try {
        this.intact(run);
        if (run.missing && !this.projects.readable(run.missing)) throw new Error("folder");
        entry.tmp = sessionDir(this.tmp());
      } catch (error) {
        door?.close();
        throw error;
      }
      // It comes from the server. Whoever has the account must not talk to an agent in the person's own files that way, nor through what it remembers of it.
      const profile = { ...rest, ...(may ? { memory } : {}), ...(run.timezone ? { timezone: run.timezone } : {}) };
      const { tmp } = entry;
      // Where its file tools reach and commands write. On `all` they reach everything.
      entry.pictures = provider === "claude" && commands && access !== "all" && !run.side && !(run.parent && !run.parent.one.own) ? realFolder(privateDir(`${tmp}p`)) : "";
      entry.memory = Boolean(profile.memory) || Boolean(known && this.recalls(provider, known));
      // Whoever goes on with what an earlier question said of the memory knows that, and not what stands in these instructions.
      entry.told = known && this.recalls(provider, known) ? known.told || UNTOLD : (may && versionOf(facts)) || null;
      entry.noted = known?.noted === true;
      const { skills, servers } = this.extras.ready(extras, { provider, workspace: folder });
      // Mending an answer opens its session with this once more, and starts none of the person's servers.
      entry.opened = {
        chat: chatId, workspace: folder, reads, ...(provider === "chatgpt" && desk && !readOnly ? { project: desk } : {}), pictures: entry.pictures, model, effort, commands, access, hears, home, ...(beside ? { review: true, side: true } : {}),
        instructions: instructions({
          profile, commands, auto, model, label: turn.agent_settings.label, access, locates: locates && Boolean(door), collects: chatFolder(place, chat), rules: place.path ? projectRules(desk || folder) : [], coordinates: desk || manages, locked: Boolean(locked),
          helper: Boolean(run.parent && !run.parent.one.own), side: run.side, project: Boolean(this.projects.where(chat)), chats: door ? chats : [], remembers: offered?.prompt || "", forgets: offered || run.parent || run.several || run.side || !this.memory?.able || !this.known.at ? "" : chat.temporary ? "temporary" : may ? "off" : "files", guide, copy: chat.copy ? "answer" : !(run.parent ? this.owner(chatId) : chat).twin || !place.path ? "" : this.projects.brings(chat) ? "task" : "chat", tree: Boolean(place.path) && this.projects.planted((run.parent ? this.owner(chatId) : chat).twin?.id),
          reads: reads.filter((one) => !run.reads.includes(one) && !run.shared?.includes(one)), pictures: entry.pictures, copies: run.reads.length > 0 || run.shared?.length > 0, skills, provider, browser: Boolean(door && !run.parent && !locked && this.looks?.there) && (this.looks.beside ? "beside" : true), simulator: Boolean(door && !run.parent && !locked && this.simulator?.way(entry)), computer: Boolean(door && !run.parent && this.computer?.way(entry)), shows: Boolean(door && !run.parent && !run.side), tells: Boolean(door && provider === "claude" && !run.parent && !run.side), handbook: Boolean(door && !run.parent && this.handbook?.able), raise: Boolean(door) && raise, leaves: Boolean(door) && !run.parent && !run.several && this.questions.able(chat),
        }),
      };
      // Summarizing the chat opens it with all of it, or the provider would read everything anew.
      entry.beside = { servers, tools: door && { url: door.url, token: door.token } };
      const opening = this.drivers[provider].open({
        ...entry.opened, ...entry.beside, owner: who, tmp, session: known?.id || "", plan: known ? this.planned(chatId, turn.position) : [],
        onSuggestion: suggests ? (text) => this.suggesting.heard(entry, text) : null,
        onTitle: run.parent || run.side || run.several ? null : (text) => this.naming?.said(chatId, text, provider),
        memory: offered && CATALOG[provider].takesMemory ? { tool: offered.tool, call: (input, gone) => this.memory.call(entry, MEMORY_TOOL, input, gone) } : null,
        // A final usage notice can share the stdout chunk with turn/completed,
        // before the promise continuation keeps the session ready.
        onIdleLimits: (windows) => {
          const active = this.running.get(chatId);
          if (this.ready.get(chatId) === entry || (active?.entry === entry && !active.stopping)) this.ofPlan(entry, { k: "limits", windows });
        },
      }).then((session) => { entry.session = session; });
      // Opening may mean downloading Codex or waiting for a sign-in. Stop does not wait for that.
      await Promise.race([opening, run.halted]).catch((error) => {
        this.clear(entry);
        throw error;
      });
      if (!entry.session) {
        // Whoever closes this program waits for the provider's.
        const late = opening.then(() => this.discard(entry), () => this.clear(entry)).then(() => this.leaving.delete(late));
        this.leaving.add(late);
        return { k: "failed", code: run.stopping };
      }
    }
    return { entry, known, missed, cut, where, may, beside, besideText, auto };
  }

  /** `words`: the same answer goes on after a pause (pause.mjs). */
  async ask(run, folder, words = "") {
    // Two programs must not write into one session.
    if (words) await run.entry.session.gone;
    const { chat: chatId, provider, turn } = run;
    // One that is being opened for this message already is the quickest there is.
    if (this.early.has(chatId)) await Promise.race([this.early.get(chatId).over, run.halted]);
    const opened = await this.opened(run, folder, words);
    if (opened.k) return opened;
    const { entry, known, missed, cut, where, may, beside, besideText, auto } = opened;
    // Whatever the answer changes must not be taken for what was there before. Where each step is asked about first, the first one waits for that and not the question.
    if (!entry.session.asksBeforeSteps) await Promise.race([run.changing?.ready, run.halted]);
    // Ended while the program opened (shutdown): no one else would close it.
    if (run.over) {
      this.discard(entry);
      return { k: "failed", code: "interrupted" };
    }
    run.session = entry.session;
    run.entry = entry;
    run.seen = known?.seen || 0;
    run.recorded = Boolean(known);
    if (run.stopping) return { k: "failed", code: run.stopping };
    // The answer it helps was stopped by a reviewer while its program opened. Nothing of it has run.
    if (run.paused && !await Promise.race([run.paused.until, run.halted])) return { k: "failed", code: run.stopping || "interrupted" };
    const hindered = this.hindered(run, words);
    if (hindered) return hindered;
    if (!words) run.writer.started();
    const own = words ? [] : (turn.attachments || []).filter((file) => file.placed);
    const said = run.letters ? run.letters.map((letter) => sealed(letter)).join("\n\n") : heardWords(turn.question, turn.agent_settings.dictated);
    const asked = own.length ? `${said}\n\n[Attached files in ${where}: ${own.map((file) => file.placed).join(", ")}]` : said;
    const last = turn.position > 1 && !words && this.store.shown(() => this.store.turn(chatId, turn.position - 1));
    const question = [followUp(last, (known?.seen || 0) >= turn.position - 1, turn.question), asked].filter(Boolean).join("\n\n");
    const undone = words ? "" : this.undo.news(chatId, known?.seen || 0);
    const moved = words || run.side || run.parent ? "" : this.projects.news(chatId, known);
    const renamed = words || run.side || run.parent ? "" : renamedNote(this.store.get(chatId), known);
    const helped = run.parent ? (entry.door ? this.helpers.together.roster(run) : "") : run.side || run.several ? "" : this.helpers.standingWish(run);
    const news = may && !words && !this.known.stale ? memoryNews(this.known.value, entry.told) : "";
    run.tells = news ? versionOf(this.known.value) : null;
    if (news) this.carries(run);
    const warning = copyNote(run.copyStatus || run.parent?.run.copyStatus);
    const lacks = words || known ? "" : leftNote(this.projects.leftOut(run.parent && !run.parent.one.own ? run.parent.run.chat : chatId, run.folder), entry.access === "all" || run.shared?.includes(run.place.path));
    const notes = `${helped}${lacks}${words ? "" : setupNote(run.setup)}${warning}${namedNote(run.named)}${picturesNote(run.images)}${cloudNote(run.cloud)}${moved && `\n\n${moved}`}${renamed && `\n\n${renamed}`}${undone && `\n\n${undone}`}${run.clashes ? `\n\n${run.clashes.note}` : ""}${run.missing ? `\n\n${run.missing.note}` : ""}${news}${words ? "" : autoNote(provider, known, auto)}${words ? "" : plannedNote(run.planned)}${words ? "" : questionsNote(run.asked)}${words || run.letters ? "" : quoteNote(turn.question)}${words ? "" : fixingNote(run.fixing)}${words ? "" : pageNote(run.page, (id) => Boolean(this.store.get(id)))}`;
    // Codex sees only what it is handed, so files it was not there for come along once more.
    // The provider also limits the total text it inlines, in the order received.
    const carried = new Map(missed.files.filter((file) => file.placed).map((file) => [file.id, file]));
    for (const file of own) carried.delete(file.id);
    const recent = [...carried.values()].slice(Math.max(0, carried.size + own.length - MOST_FILES));
    const attached = [...own, ...recent].slice(0, MOST_FILES).map((file) => ({ name: file.placed, source: this.attached(run, file) })).filter(({ source }) => fs.existsSync(source));
    const counted = {}, whole = withHistory(missed, question + notes, cut, counted);
    const takesOver = last && !words && !run.side && !run.parent && !run.several && missed.count > 0 && last.provider !== provider;
    // A replacement may share the run. Only this attempt owns its callbacks.
    let listening = true, dispatched = false;
    const begin = async () => {
      if (!listening || run.over) return { k: "failed", code: "interrupted" };
      await this.gate.settled(provider, { force: true });
      // A review can pause an unsent helper while the provider opens. Recheck the account after each pause.
      while (run.parent && run.paused && !run.sentAt) {
        if (!await run.paused.until) return { k: "failed", code: run.stopping || "interrupted" };
        await this.gate.settled(provider, { force: true });
      }
      if (!listening || run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
      // Only before the first send. A running repair may itself have pushed a new commit.
      if (run.fixing && !run.begun) {
        // Provider files also change during ordinary use. Confirm the account before interpreting a change.
        for (let attempt = 0; attempt < 2; attempt++) {
          const { marks } = this.gate.providers.now()[provider];
          const changed = await Promise.race([run.fixing.changed().catch(() => true), run.halted]);
          if (!listening || run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
          if (changed) return { k: "failed", code: "checkout_changed" };
          if (marks === this.gate.providers.now()[provider].marks) break;
          await this.gate.settled(provider, { force: true });
          if (!listening || run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
          const refused = this.strayed(run);
          if (refused) return refused;
        }
      }
      const refused = this.strayed(run) || this.hindered(run, words);
      if (refused) return refused;
      this.dispatch(run, Date.now());
      dispatched = true;
      if (takesOver) turn.agent_handoff = handedOver(missed, counted.told, (known?.seen || 0) > 0);
      return null;
    };
    if (run.mute) this.blocked(run, run.mute);
    const asking = entry.session.ask(words || (beside ? [besideText, beside.pending, whole].filter(Boolean).join("\n\n") : whole), (event) => {
      if (!listening || run.over) return;
      run.heard = Date.now();
      if (this.ofPlan(run, event) || this.shut) return;
      // Known as soon as the provider program says so: cut off before its end, its record is there all the same.
      if (event.k === "session") this.began(chatId, provider, event.id, folder);
      // Stop saves the visible text before signalling the provider.
      // A token already in transit must not move that boundary. Keep
      // processing receipts for notes and tools that were already read.
      if (run.stopping === "cancelled" && (event.k === "text" || event.k === "aside")) return;
      if (event.k === "session") return;
      if (event.k === "blocked") {
        this.blocked(run, event.reason);
        return;
      }
      const note = event.k === "note" ? this.delivered(run, event.id) : null;
      // This program's own words to the model are nobody's in the chat.
      if (note?.app) return;
      const received = note ? { ...event, ...(note.files ? { note_files: note.files } : {}), ...(note.letter ? { text: note.from.text, from_chat: sender(note.from, { text: note.from.answer }) } : note.from ? { text: note.from.text, from_helper: note.from.title } : note.dictated ? { text: note.text, dictated: true } : {}), from_agent: note.fromAgent === true } : event;
      this.after?.heard(run, note?.letter ? { k: "letter", text: note.from.text } : note?.fromAgent ? received : event);
      if (CAME.includes(event.k)) run.came = true;
      if (event.k === "wrote") return;
      const works = !BEFORE.includes(event.k);
      if (works) this.underWay(run);
      run.writer.handle(received);
      if (run.parent && ["model", "rerouted"].includes(event.k)) this.helpers.answeredBy(run);
      if (note && !note.fromAgent) this.coordination?.added(run, note.text);
      // Save before removing it from the outbox so recovery can find it in the turn.
      if (note?.letter && this.saveNow(run)) this.letters?.received(event.id);
      // Codex takes a note only once its turn has an id, which it has by its first sign of work.
      if (works && dispatched) this.passOnEarly(run);
    }, {
      attachments: attached, working: () => run.folder || folder, begin, there: () => listening && !run.over && this.may(run),
      hold: (request, withdrawn) => {
        if (!listening || run.over) return { action: "over" };
        run.came = true;
        return questioned(run, request, withdrawn);
      },
      inspected: run.writer.pictures && !run.parent && !run.unprompted ? file => {
        if (listening && !run.over && !run.stopping) run.writer.preview(run.writer.pictures.inspected(file));
      } : undefined,
      shows: Boolean(entry.door && !run.parent && !run.side), tells: Boolean(entry.door && !run.parent && !run.side),
      hints: (handoff) => (listening && !run.over && run.hints?.(handoff)) || null,
      noted: () => run.changing?.ready,
      waits: () => listening && !run.over && this.relief?.breath(run),
    });
    // Whatever the provider program does with a Stop, the chat is free again.
    const given = run.halted.then(() => new Promise((resolve) => {
      // A retracted question never passed begin, so no provider work needs time to stop.
      if (run.stopping === "task_changed" && !run.sentAt) return resolve({ k: "failed", code: run.stopping });
      setTimeout(() => resolve({ k: "failed", code: run.stopping }), STOP_LIMIT).unref();
    }));
    const result = await Promise.race([asking, given]).finally(() => { listening = false; });
    if (result.code === "session_lost" && !run.over) {
      this.remember(chatId, provider, null);
      entry.lost = true;
      // The provider may already have written to disk without reporting a single step.
      if (dispatched || (!words && (run.begun || run.came))) return { k: "failed", code: "session_uncertain" };
      return result;
    }
    // Once this program closes, the chat may already be another one's to write.
    // A session ID on cancellation does not mean the withheld question was read.
    if (result.session && !run.over && !turn.withheld && !unsent(turn)) {
      this.began(chatId, provider, result.session, folder);
      // A confirmed Stop advances the session unless it would hide a warning
      // this attempt received but never acted on.
      const read = result.k === "done" || (result.code === "cancelled" && run.stopping === "cancelled" && (!cut || !withoutWork(turn)));
      this.remember(chatId, provider, { ...this.belongs(run), id: result.session, origin: run.origin, memory: entry.memory, seen: run.seen, ...(run.begun ? { begun: turn.position } : {}) });
      run.read = read;
    }
    return result;
  }

  /** Where a picture that an answer names may lie (shown.mjs). What it ran wrote into its `tmp` as well. */
  looksIn({ folder, place, reading = [], entry }) {
    return { folder, language: this.known.value.language, pictures: entry?.pictures, all: entry?.access === "all", roots: [folder, ...reading, entry?.tmp, entry?.pictures].filter(Boolean), tmp: this.tmp() };
  }

  /** Asked right before the question goes out, for a program can take its time to open: how the answer ends without it, or null. `words`: it goes on after a pause. */
  hindered(run, words = "") {
    // The plan was used up meanwhile, so asking would be in vain. While the person decided over a pause it may be free again.
    if (!run.stopping && run.spent && !(run.spent.resets_at * 1000 <= Date.now())) return run.spent;
    const hindered = this.gate.refused({ to: run.provider, run, ground: run, who: words ? run.who : undefined });
    // A window that filled during a pause is a local stop, not a new refusal by the provider.
    if (hindered?.code === "limit_reached") run.spent = hindered;
    if (hindered) return hindered;
    const who = this.gate.account(run.provider);
    // Somebody else signed in in the middle of the answer, which goes on with a note: what it has done is in the other one's session.
    if (!who) return { k: "failed", code: "signed_out", withheld: true };
    if (run.begun && who !== run.who) return this.changedLogin(run);
    if (run.entry.who !== who || run.entry.generation !== this.gate.providers.generation(run.provider)) return this.changedLogin(run);
    // A window can fill while the helper opens. Only the person may try the plan anyway.
    if (run.parent && !run.parent.one.own && run.turn.asked_by !== "user" && !words && !run.sentAt) {
      const until = this.gate.providers.spentUntil(run.provider);
      if (until) {
        run.spent = { k: "failed", code: "limit_reached", resets_at: Math.ceil(until / 1000) };
        return run.spent;
      }
    }
    run.who = who;
    return null;
  }

  // An interruption from a crash can still be resumed with its question.
  // An interruption at the account check must keep it out of future prompts.
  changedLogin({ agreed, pledged, provider }) {
    const code = agreed || pledged ? (this.gate.account(provider) ? "account_changed" : "signed_out") : "interrupted";
    return { k: "failed", code, withheld: true };
  }

  /**
   * What was ordered before holds only as it was agreed to (agreed.mjs), and only
   * as long as nobody takes it back: how it ends otherwise, or null. Asked right
   * before the question goes out as well. The folder is looked after by `intact`.
   */
  strayed(run) {
    const { agreed, provider, parent, planned } = run;
    if (run.stopping || run.over) return null;
    // Whose account the task was not confirmed for is told as that, also where the switch itself is only noticed now.
    const unconfirmed = parent && agreed?.scheduled && departs(this.gate.providers, agreed, { plans: [provider] });
    const then = run.verified || run.signedIn;
    const changes = unconfirmed ? 0 : this.gate.providers.generation(provider) - then[provider].turns;
    // A helper cannot choose a new account for its parent, even on a plan
    // outside a scheduled order. A retry already has a confirmed generation.
    if (changes > 1 || (changes && (run.verified || parent))) return this.changedLogin(run);
    // Where the app chose the plan, it goes to the account the yes was for and to nobody else (balancer.mjs).
    if (run.pledged && this.gate.account(provider) !== run.pledged) return this.changedLogin(run);
    if (!agreed && changes && this.gate.providers.same(provider, then) === UNKNOWN) return this.changedLogin(run);
    if (!agreed) return null;
    const asked = parent?.one.own ? parent.run : run;
    if ((asked.later || asked.fixing) && !run.begun && this.store.get(asked.chat)?.archived_at) return { k: "failed", code: "cancelled" };
    if (run.fixing && !run.begun && !run.fixing.atHead()) return { k: "failed", code: "checkout_changed" };
    if (asked.later?.withdrawn && !run.sentAt) return { k: "failed", code: "cancelled" };
    if (asked.later?.order && !run.begun) {
      if (asked.later.order.connection !== this.access.device || !this.later.wanted(asked.later.order)) return { k: "failed", code: "cancelled" };
      if (!sameTarget(this.store.get(asked.chat), agreed.target)) return { k: "failed", code: "folder_gone" };
    }
    const overtaken = planned && !run.begun ? this.plans.overtaken(planned) || this.plans.refusal(planned.order) : "";
    if (overtaken) return { k: "failed", code: overtaken };
    if (unconfirmed) {
      parent.run.unconfirmed = provider;
      return { k: "failed", code: "helper_account" };
    }
    return departs(this.gate.providers, agreed, { plans: [provider] }) ? this.changedLogin(run) : null;
  }

  /** Where the record of this answer lies, if not with its chat, whose account it is (a hash, no address), and what it knows of the memory (memory.mjs). */
  belongs({ home, who, entry }) { return { ...(entry.auto && { auto: true }), ...(home && { home }), ...(who && { who }), ...(entry.saves && { saves: true }), ...(entry.told && { told: entry.told }), ...(entry.noted && { noted: true }) }; }

  /** Recovery must distinguish a queued question from a sent one even before the first sign of work. */
  dispatch(run, at) {
    run.sentAt = at;
    // The first dispatch counts for the whole comparison, even if the model
    // fails before its first word or needs a replacement session.
    const comparison = run.parent?.one.own && run.parent.run;
    if (at && comparison && comparison.turn.withheld) {
      delete comparison.turn.withheld;
      if (comparison.later?.order) comparison.later.sentOne = true;
      this.saveNow(comparison);
    }
    if (!run.turn.resumed && !run.turn.withheld) return;
    if (at) {
      delete run.turn.withheld;
      if (run.turn.resumed) run.turn.sent = true;
    } else if (run.turn.resumed) {
      delete run.turn.sent;
      run.turn.withheld = true;
    }
    this.saveNow(run);
  }

  /** From its first sign of work on there is something to go on with, and the provider's own record has the question. Written down at once, for this program may die before the end. */
  /** What consens refused, for the person. Only a fixed reason gets here (asking.mjs). */
  blocked(run, reason) {
    // What the person can change themselves stays in view once the answer is there.
    const stays = LOCKS.includes(reason);
    if (!run.stopping) run.writer.activity("blocked-" + reason, "note", "progress", { text: say("block." + reason, this.known.value.language), noted_at: new Date().toISOString(), ...(stays ? { stays } : {}) });
  }

  underWay(run) {
    if (run.begun) return;
    run.begun = true;
    run.turn.begun = true;
    // Preparing the prompt alone does not mean the provider received the reports.
    const { id } = run.entry.session;
    if (id && run.turn.resumed && run.recalled?.length) {
      run.turn.recalled = { session: turnId(run.provider, id), ids: run.recalled };
    }
    if (run.tells) run.entry.told = run.tells;
    this.saveNow(run);
    if (id) this.remember(run.chat, run.provider, { ...this.belongs(run), id, origin: run.origin, memory: run.entry.memory, seen: run.seen, begun: run.turn.position });
    if (run.letters) this.letters?.received(...run.letters.map(({ id }) => id));
    this.naming?.begun(run);
  }

  /** What happened in the chat that the provider's own record does not have, and what to say of an answer that was cut off just before. */
  missed(run, known) {
    // One of several knows of the conversation what the chat it answers in has.
    const parent = run.parent?.one.own && run.parent.run;
    const { chat, turn } = parent || run;
    let cut = "", uncertain = "";
    const missed = history(this.store, chat, parent ? 0 : known?.seen || 0, turn.position, {
      limit: run.planned?.fresh ? TOLD_RUNS : Infinity,
      skip: parent ? null : (one) => this.letters?.comes(one),
      onLast: (last, empty) => {
        if (parent || last.position <= this.store.get(chat).replacedThrough || !resumable(last)) return false;
        // No receipt means the earlier warning might still be needed too.
        if (empty) {
          if (!run.planned?.fresh) uncertain ||= cutOff(last, { held: false });
          return false;
        }
        // Whatever was missing before stood in front of its question.
        const held = known?.begun === last.position;
        // The record may have received the reports in a later continuation
        // whose first words never reached disk. The warning still belongs to last.
        if (!run.planned?.fresh) cut = cutOff(last, { held, helpers: this.helpers.recall(run, known) });
        return held;
      },
    });
    return { missed, cut: [cut, uncertain].filter(Boolean).join("\n\n") };
  }

  /** The list a session was at last, for a program that takes it up again: Claude Code only says what changes in it. */
  planned(chat, before) {
    for (const turn of this.store.turnsBefore(chat, before, Math.max(0, before - PLAN_TURNS))) {
      const plan = turn.agent_activity?.findLast(({ name, items }) => name === "update_plan" && items);
      if (plan) return plan.items;
    }
    return [];
  }

  /** A provider program that is running anyway for this account, or null. */
  session(provider, owner) {
    const open = [...[...this.running.values()].filter((run) => run.provider === provider), ...[...this.ready.values()].filter((entry) => entry.provider === provider)];
    return open.find((run) => run.session?.alive && (run.who || run.entry?.who || owner) === owner
      && (owner !== this.gate.account(provider) || this.current(run)))?.session || null;
  }

  /** The profile as last seen; a question waits only while there has never been one or something in it has changed. */
  async readProfile() {
    const fresh = this.refreshProfile();
    if (this.known.at && !this.known.stale) return this.known.value;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, PROFILE_WAIT); });
    await Promise.race([fresh, late]);
    clearTimeout(timer);
    return this.known.value;
  }

  /** Called with every greeting of the server, so that the first question finds it here. */
  refreshProfile() {
    if (!this.known.stale && Date.now() - this.known.at < PROFILE_FRESH) return Promise.resolve();
    if (this.fetching) return this.fetching;
    const fetching = this.profile().then((value) => {
      // One that was asked for before the last change may not know of it.
      if (value && this.fetching === fetching) this.known = { at: Date.now(), value };
    }).catch(() => {}).finally(() => { if (this.fetching === fetching) this.fetching = null; });
    this.fetching = fetching;
    return fetching;
  }

  /** The memory has changed: the next question of a chat that knows it reads the profile first. */
  outdated() {
    this.known = { ...this.known, stale: true };
    this.fetching = null;
  }

  collect(run, folder, before) {
    const kept = [];
    let shared = 0;
    for (const name of changedFiles(folder, before, run.writer.pictures?.versions)) {
      const bytes = shared === MAX_RESULTS ? "large" : takeResult(folder, name);
      if (bytes === "large") kept.push(name);
      if (!Buffer.isBuffer(bytes)) continue;
      const file = {
        id: randomBytes(16).toString("hex"), name: path.basename(name), title: "", mime: typeOf(name), size: bytes.length, status: "ready",
        created_at: new Date().toISOString(), kind: "vm_file", turn_id: run.turn.id, origin: { source: "vm", path: name },
      };
      try {
        this.store.saveFile(run.chat, file, bytes);
      } catch {
        this.store.dropFile(run.chat, file.id);
        kept.push(name);
        continue;
      }
      run.writer.shared(file, shared);
      shared += 1;
    }
    // A result the page cannot offer is named in the answer, or the person would never learn of it.
    if (kept.length) run.writer.text(`\n\n${keptFiles(kept, path.basename(folder), this.known.value.language)}`);
  }

  /** Text so far survives a crash of this program. */
  keep(run) {
    if (run.over || run.live.seq === run.kept) return;
    run.kept = run.live.seq;
    this.saveNow(run);
  }

  saveNow(run) {
    try {
      if (this.store.get(run.chat)) {
        this.store.saveTurn(run.turn);
        if (run.turn.stopped) run.stopSaved = run.live.seq;
      }
      return true;
    } catch (error) {
      this.log("save_failed", { chat: run.chat, error: error.code || error.name });
      return false;
    }
  }

  end(run, result) {
    if (run.over) return;
    run.over = true;
    this.spared(run, true);
    run.holds.close();
    this.looks?.leave(run);
    this.simulator?.end(run);
    this.computer?.end(run);
    if (run.changing) this.changes.drop(run.changing);
    // Keep the withdrawal before close removes the pending turn's only record of it.
    if (run.turn.named) this.consens.over(run.request, run.turn.stopped);
    // Whatever goes wrong with the words, the chat must be free again and the page must hear of the end.
    try {
      const dated = result.code === "limit_reached" && !run.apart && this.current(run);
      const reset = Math.max(result.resets_at || 0, run.refused?.resets_at || 0);
      this.conclude(run, dated ? { ...result, resets_at: this.freeAgain(run.provider, reset) } : result);
    } catch (error) {
      this.log("end_failed", { chat: run.chat, error: error?.code || error?.name });
      run.live.record("error", { error: FAILURES.program_error, code: "program_error", recoverable: false });
    }
    const alike = this.alike(run);
    // Stop or a crash can end the answer while a command still writes. Keep the folder, not the provider slot.
    if (run.folder && this.works(run) && run.session?.gone && (run.stopping || !run.session.alive)) {
      const writer = { chat: run.chat, folder: run.folder };
      this.stoppingWriters.add(writer);
      run.session.gone.then(() => {
        this.stoppingWriters.delete(writer);
        this.next();
      });
    }
    if (this.running.get(run.chat) === run) this.running.delete(run.chat);
    this.live.finish(run.chat, run.request);
    if (run.parent) this.helpers.ended(run);
    // However it ended, nobody waits for them any more.
    if (run.helpers.length) this.helpers.stop(run, resumable(run.turn) ? "interrupted" : "cancelled");
    run.entry?.door?.forget();
    if (run.planned) this.plans?.ended(run);
    if (run.fixing) this.fixer?.ended(run);
    this.news.ended(run);
    // A reply after Settle reopens the chat. The page needs the actual
    // entry with its project, even when it already knows the running task.
    if (run.found?.archived_at && !this.store.known(run.chat)?.archived_at) this.tasks.listed(run.chat);
    this.told(run);
    if (run.apart) this.next();
    // One that never left the line says nothing about its provider.
    else if (!run.queued) {
      this.keepWarm(run);
      this.suggesting?.ended(run);
      this.heard(run, result, alike);
      this.next();
    }
    // Last, so that whoever stands in line has the place before anything else begins.
    this.after?.ended(run);
    this.letters?.ended(run);
    this.coordination?.ended(run);
    this.log("run_ended", { chat: run.chat, provider: run.provider, code: result.code || "ok", ms: Date.now() - run.startedAt });
  }

  /** How many runs its provider has at this moment, this one included. */
  alike({ provider, holds, side }) { return this.busy.filter((one) => one.provider === provider).length + (holds && !side ? 0 : 1); }

  /**
   * Whether what a provider says of the plan while `run` is answered is about
   * the account whose plan is shown. After somebody else signed in, a program
   * that is still at work goes on with the one it began with.
   */
  current({ provider, who, entry, generation = entry?.generation }) {
    const now = this.gate.account(provider);
    return now !== UNKNOWN && (!who || who === now) && (generation === undefined || generation === this.gate.providers.generation(provider));
  }

  /**
   * What a provider program says of its plan while it answers. Returns whether
   * that is all the event was about. A refusal counts at once, for its end can
   * take a while and the others would ask in vain until then.
   */
  ofPlan(run, event) {
    if (event.k === "limits") {
      if (this.current(run)) this.onLimits(run.provider, event.windows);
    } else if (event.k === "spent") {
      if (!this.current(run)) return true;
      const said = { k: "failed", code: "limit_reached", resets_at: this.freeAgain(run.provider, event.resets_at) };
      if (repeatedLimit(run, said)) return true;
      run.refused = said;
      this.onOutcome(run.provider, said, run.startedAt);
      this.giveUp(run.provider, said);
    } else return false;
    return true;
  }

  /**
   * What the provider said last counts for its plan, whatever ends the answer
   * itself, and at once: until the end of the answer others could still ask in
   * vain. What it is told itself in place of asking (`spent`) is nothing new:
   * the plan may be free again by the time a slow program is open.
   */
  heard(run, said, alike = this.alike(run)) {
    if (run.outcomeCounted) return;
    // A caller may return a copy with the reset time. Even a local refusal must stay settled.
    run.outcomeCounted = true;
    if (said === run.spent) return;
    this.slots.ended(run.provider, said.k === "done" ? "" : said.code, alike);
    if (!this.current(run)) return;
    if (repeatedLimit(run, said)) return;
    // One that was refused and got its answer all the same shows that the plan is free.
    this.onOutcome(run.provider, said, run.refused ? Infinity : run.askedAt || run.startedAt);
    if (said.code === "limit_reached") this.giveUp(run.provider, said);
  }

  /** For a question beside an answer that is no run of its own: it counts for its plan like one. `hindered` as above. */
  asking(provider, given) {
    const asker = { provider, generation: this.gate.providers.generation(provider), startedAt: Date.now(), get who() { return given().who; } };
    return {
      heard: (event) => this.ofPlan(asker, event),
      begin: () => this.gate.last(asker, given),
      ended: (result) => this.heard(asker, result),
    };
  }

  /** The plan is used up: whoever is about to ask the provider, for the first time or once more, hears so instead of asking in vain. */
  giveUp(provider, { code, resets_at: said }) {
    const resets_at = this.freeAgain(provider, said);
    const result = { k: "failed", code, resets_at };
    const refusedAt = Date.now();
    for (const run of [...this.running.values()]) {
      // One that is still preparing the folders asks this plan a moment later.
      if (run.several) (run.spentPlans ||= {})[provider] = { code, ...(resets_at ? { resets_at: iso(resets_at) } : {}) };
      if (run.provider !== provider || run.several) continue;
      run.refusedAt = refusedAt;
      if (run.queued) this.end(run, result);
      else run.spent = result;
    }
  }

  conclude(run, result) {
    const { turn } = run;
    run.writer.end();
    const before = this.store.get(run.chat);
    let chat = this.questions.concluding(run, result.code === "cancelled") || before;
    if (!chat) {
      run.live.record("error", { error: FAILURES.cancelled, code: "cancelled", recoverable: false });
      return;
    }
    // Written down together with the end of the turn: until then it counts as cut off.
    if (run.read) chat = seenThrough(chat, run.provider, turn.position);
    let failure = result.k === "done" ? null : result;
    if (run.parent && failure?.code === "limit_reached") turn.refused_owner = run.who || run.entry?.who || this.gate.account(run.provider);
    run.found = { unseen: stillUnread(chat, turn), archived_at: chat.archived_at };
    if (run.missing) this.kept.after(run.chat, turn);
    let saved = this.close(chat, turn, failure, result.context);
    const next = this.later?.ahead(run, turn);
    if (next?.lapsed) {
      turn.agent_failure.lapsed = next.lapsed;
      saved = this.ended(chat, turn);
    }
    if (!failure) this.after?.concluding(run, turn);
    const keep = () => {
      // Archiving withdraws a queued continuation. Its cancellation is not a
      // new answer, including when the first write has to be retried.
      if (chat.archived_at && failure?.code === "cancelled" && run.later?.order && !run.sentAt && !run.later.sentOne) {
        saved.archived_at = chat.archived_at;
      }
      return this.store.keep(saved, turn);
    };
    const error = keep();
    if (error) this.log("save_failed", { chat: run.chat, error: error.code || error.name });
    if (run.leaves || before.questions) this.tasks.listed(run.chat);
    if (openIn(before).length && !openIn(saved).length) this.news.settled(run.chat);
    // Once the turn is on disk, recover() can rebuild the chat. Changing
    // that answer to a failure now would disagree with it after a restart.
    if (error && this.store.waiting(this.store.turnFile(run.chat, turn.position))) {
      failure ||= { code: noSpace(error) ? "disk_full" : "program_error" };
      delete turn.agent_review;
      saved = this.close(chat, turn, failure);
      keep();
    } else if (next?.at) {
      try {
        this.later.keep(run.chat, next);
        run.resumes = next.at;
      } catch (problem) {
        this.log("later_failed", { chat: run.chat, error: problem.code || problem.name });
      }
    }
    // Said in the frame alone: whether it still goes on is up to the order, not to the turn.
    let told = run.resumes ? { ...turn, agent_failure: { ...turn.agent_failure, later: new Date(run.resumes).toISOString(), ...(next.shown.balance ? { balance: next.shown.balance } : {}) } } : turn;
    // A user stop stays final, even for the retry in ChatStore. Only the
    // stream needs to warn that its last receipts are still in memory.
    if (turn.error_code === "cancelled" && !run.queued && noSpace(error) && run.stopSaved !== run.live.seq
      && this.store.waiting(this.store.turnFile(run.chat, turn.position))) {
      told = { ...turn, error_code: "disk_full", agent_failure: { code: "disk_full", error: FAILURES.disk_full } };
    }
    if (turn.status === "failed") run.live.record("error", errorFrame(saved, told));
    else run.live.record("final", finalFrame(saved, turn));
  }

  /** Marks the turn as over and returns the chat as it is afterwards. */
  close(chat, turn, failure, context = null) {
    const now = new Date().toISOString();
    turn.updated_at = now;
    if (turn.agent_settings.letters && turn.withheld && !turn.begun && turn.agent_wait_seconds === undefined) {
      turn.agent_wait_seconds = Math.max(0, Date.parse(now) - Date.parse(turn.created_at)) / 1000;
    }
    if (failure === null && context) turn.agent_context = context;
    delete turn.stopped;
    delete turn.named;
    // Those of an answer that broke off can go on with it.
    this.helpers.settle(turn, !failure || failure.code === "cancelled" ? "cancelled" : "interrupted");
    if (failure?.code !== "disk_full" && this.several.answered(turn)) failure = null;
    if (undecided(turn)) this.several.gather(turn);
    for (const item of turn.agent_activity) {
      // The setup command of a worktree can outlast the answer, and its end is written here then (`setUp`).
      if (item.kind === "tool" && item.status === "running" && !(item.behind && this.setups?.at(item.id))) item.status = failure ? "cancelled" : "succeeded";
      // Only after a crash: nobody can answer it any more.
      if (item.kind === "hold" && item.state === "waiting") item.state = "over";
    }
    if (failure) {
      delete turn.completed_at;
      delete turn.agent_finish_reason;
      if ((failure.withheld && !turn.begun) || unsent(turn)) turn.withheld = true;
      const code = FAILURES[failure.code] ? failure.code : "provider_error";
      if (code === "checkout_changed") turn.withheld = true;
      const resetsAt = iso(failure.resets_at);
      Object.assign(turn, {
        status: "failed", failed_at: now, error_code: code,
        agent_failure: { code, error: FAILURES[code], ...(resetsAt ? { resets_at: resetsAt } : {}) },
      });
      if (resumable(turn)) turn.agent_failure.resumable = true;
      if (turn.agent_settings.planned) turn.agent_failure.planned = true;
    } else Object.assign(turn, { status: "completed", completed_at: now, agent_finish_reason: "stop" });
    delete turn.sent;
    return this.ended(chat, turn);
  }

  /** The chat as its answer that has ended leaves it. */
  ended(chat, turn) {
    const failure = turn.status === "failed" ? { code: turn.error_code } : null;
    // What nobody read of the person's words answered nothing.
    const { lent, ...rest } = freed(chat);
    // A Stop is no news to the person who pressed it, and a helper's end is told by the answer it helps.
    const unseen = failure?.code === "cancelled" ? stillUnread(chat, turn) : chat.parent ? null
      : { state: failure ? "failed" : "done", provider: turn.provider, turn: turn.id, request: turn.client_request_id, ...helping(turn), ...(failure ? { code: turn.agent_failure.code, resets_at: turn.agent_failure.resets_at, ...(turn.agent_failure.resumable ? { resumable: true } : {}), ...(turn.agent_failure.lapsed ? { lapsed: turn.agent_failure.lapsed } : {}), ...(turn.agent_failure.planned ? { planned: true } : {}) } : {}) };
    const closed = { state: !failure ? "done" : failure.code === "cancelled" ? "stopped" : "failed", ...(failure && failure.code !== "cancelled" ? { code: failure.code } : {}) };
    return { ...rest, ...lent, model_label: answerLabel(turn.agent_settings) || chat.model_label, updated_at: turn.updated_at, archived_at: null, running: 0, closed, unseen, gist: failure ? "" : undecided(turn) ? this.several.gist(turn) : gistOf(turn.assistant_response), ...(turn.assistant_response ? { answered: true, provider: turn.provider } : {}) };
  }

  /** The programs of the last chats stay ready for the next question. After a Stop one goes, and with it what its commands left running. */
  keepWarm(run) {
    const { entry } = run;
    if (!entry) return;
    // One that may read a copy may do so for this answer only.
    if (run.stopping || run.parent || run.missing || entry.lost || unheard(run) || !this.current(entry) || !entry.session.alive || this.lost(entry) || !this.store.get(run.chat) || this.shut) {
      this.discard(entry);
      return;
    }
    this.closeWarm(run.chat);
    entry.asked = true;
    this.hold(entry);
  }

  hold(entry) {
    const time = entry.asked ? this.warmFor : Math.min(this.warmFor, this.earlyFor);
    this.ready.set(entry.chat, entry);
    while (this.ready.size > WARM_AT_ONCE) this.closeWarm(this.ready.keys().next().value);
    this.watchWarm(entry, Date.now() + time * (entry.beside.servers.length ? WITH_SERVERS : 1));
  }

  async watchWarm(entry, until) {
    const kept = () => this.ready.get(entry.chat) === entry;
    if (!await this.mayWarm().catch(() => false)) {
      await this.suggesting?.let(entry);
      if (kept()) this.closeWarm(entry.chat);
      return;
    }
    if (!kept()) return;
    entry.timer = setTimeout(() => (Date.now() >= until ? this.closeWarm(entry.chat) : this.watchWarm(entry, until)), Math.min(WARM_CHECK, Math.max(1, until - Date.now())));
    entry.timer.unref();
  }

  /**
   * Opens the provider program for a message the person is still writing
   * (static/js/connect-warm.js): no model is asked, and nothing of the message
   * is known. It is opened as for an answer, so `ask` finds it ready or, where
   * anything is different by then, opens another. `auto`: the message will
   * switch on Full auto. Resolves to whether one waits.
   */
  async warmUp(chatId, { provider, model, label, effort, place, device, auto = false, signed = false, check, suggests, raises = false, timezone }) {
    this.spare(chatId);
    const busy = () => !this.store.get(chatId) || Boolean(this.refusal(chatId, ""));
    // On a computer the person wants spared nothing is opened that may not be needed.
    if (busy() || this.easy?.on || !await this.mayWarm().catch(() => false)) return false;
    // Only one at a time: what the page chose meanwhile comes with its next word.
    if (this.early.has(chatId)) return this.early.get(chatId).over;
    if (busy()) return false;
    const chat = this.store.get(chatId);
    const run = {
      signedIn: this.gate.providers.now(),
      early: { auto, signed: signed && (!chat.turn_count || chat.signed === true) }, chat: chatId, provider, model, effort, timezone, place, device, check, suggests, raises, reads: [Coordination.folder(chat, place)].filter(Boolean), stopping: "", over: false, folder: "",
      turn: { position: chat.turn_count + 1, agent_settings: { label } }, at: place.path ? identityOf(place.path) : "",
    };
    run.halted = new Promise((resolve) => { run.halt = resolve; });
    const opening = { run, over: null };
    try {
      run.folder = this.folder(chatId);
      run.lies = run.folder === place.path ? run.at : identityOf(run.folder);
      this.early.set(chatId, opening);
      opening.over = this.opened(run, run.folder).then(({ entry }) => {
        if (!entry) return false;
        if (run.stopping || this.shut || !this.current(entry) || this.lost(entry) || !this.store.get(chatId)) {
          this.discard(entry);
          return false;
        }
        this.hold(entry);
        // The message asks who is signed in and would wait for the answer, so what the start changed is looked at now.
        setTimeout(() => { if (!this.shut) this.gate.settled(provider).catch(() => {}); }, NOTED).unref();
        return true;
      }).catch((error) => {
        this.log("warm_failed", { chat: chatId, provider, error: error.code || error.name });
        return false;
      }).finally(() => { if (this.early.get(chatId) === opening) this.early.delete(chatId); });
    } catch (error) {
      this.early.delete(chatId);
      this.log("warm_failed", { chat: chatId, provider, error: error.code || error.name });
      return false;
    }
    return opening.over;
  }

  /** A chat without a message lives as long as somebody writes one. `made`: it was made for that. */
  spare(chatId, made = false) {
    if (!made && !this.spares.has(chatId)) return;
    clearTimeout(this.spares.get(chatId));
    const timer = setTimeout(() => {
      this.spares.delete(chatId);
      if (this.store.get(chatId)?.turn_count === 0 && !this.running.has(chatId)) this.unused(chatId).catch((error) => this.log("clean_failed", { error: error.code || error.name }));
    }, this.earlyFor);
    timer.unref();
    this.spares.set(chatId, timer);
  }

  /** Somebody wrote in it or put a file there, so it stays like any other. */
  taken(chatId) {
    clearTimeout(this.spares.get(chatId));
    this.spares.delete(chatId);
  }

  /** Of one chat, or of all, those that are only being opened included. */
  closeWarm(chatId = "") {
    for (const { run } of [...this.early.values()]) {
      if (chatId && run.chat !== chatId) continue;
      run.stopping ||= "cancelled";
      run.halt();
    }
    this.closeReady(chatId);
  }

  closeReady(chatId = "") {
    for (const entry of [...this.ready.values()]) {
      if (chatId && entry.chat !== chatId) continue;
      this.ready.delete(entry.chat);
      clearTimeout(entry.timer);
      this.discard(entry);
    }
  }

  discard(entry) {
    entry.door?.close();
    if (entry.tmp) this.marks = [...this.marks.filter((tmp) => tmp !== entry.tmp), entry.tmp].slice(-MARKS);
    entry.session.close();
    const gone = Promise.resolve(entry.session.gone).then(() => { this.clear(entry); this.leaving.delete(gone); });
    this.leaving.add(gone);
  }

  /** Resolves when the programs that were told to end are gone, or a moment later. */
  async quiet() {
    // Whoever just ended is told so only after everybody heard of it.
    await null;
    if (!this.leaving.size) return;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, LAST_WORDS); });
    await Promise.race([Promise.all(this.leaving), late]);
    clearTimeout(timer);
  }

  /** What a provider program wrote after its chat was deleted goes as well. */
  clear(entry) {
    entry.door?.close();
    sweep(entry.tmp);
    if (entry.pictures) sweep(entry.pictures);
    if (this.store.gone(entry.chat)) for (const dir of new Set([this.store.path(entry.chat), entry.home])) sweep(dir);
  }

  /** `reason` is why it ends: the user's Stop, or a rule of this program. */
  stop(chatId, request, reason = "cancelled") {
    const active = this.of(chatId);
    const run = active.find((other) => other.request === request) || (reason === "cancelled" && active.find((other) => other.following && other.following === request));
    if (!run) return false;
    // A final Stop can overtake a technical interruption while the program is still closing.
    if (!run.stopping || (reason === "cancelled" && run.stopping !== reason && run.writer)) {
      run.stopping = reason;
      if (reason === "cancelled" && run.writer) {
        // Final also when this program dies before the provider's does.
        if (!run.queued) {
          run.turn.stopped = true;
          this.saveNow(run);
        }
      }
      run.halt();
      run.holds?.close("over", reason === "cancelled");
      this.helpers.stop(run, reason);
      if (run.queued) this.end(run, { k: "failed", code: reason });
      run.session?.stop();
    }
    return true;
  }

  /** Ends whatever this program still does for a chat, its helpers included, so its folder and records can go. */
  async release(chatId) {
    for (const run of [...this.running.values()].filter((one) => one.chat === chatId || one.parent?.run.chat === chatId)) {
      this.stop(run.chat, run.request);
      await run.finished;
    }
    this.naming?.close(chatId);
    this.suggesting?.drop(chatId);
    this.closeWarm(chatId);
    this.live.forget(chatId);
  }

  /** Those in line first, or each stopped one would let the next begin. */
  stopAll(reason = "cancelled") {
    this.naming?.close();
    this.suggesting?.close();
    for (const run of [...this.running.values()].sort((a, b) => Number(Boolean(b.queued)) - Number(Boolean(a.queued)))) this.stop(run.chat, run.request, reason);
  }

  /**
   * Resolves to whether this program answers for the note from now on: it is
   * read, or it stands in the turn as `unread_notes`, also after a crash. On
   * false the page still has it. A `letter` of another chat stays with
   * letters.mjs until it is read, so nothing of it stands in the turn before.
   */
  async note(chatId, request, { id, text, dictated = false, fromAgent = false, letter = false, from = null, images = [] }) {
    const run = this.running.get(chatId);
    // Forwarding to a helper, a second model or a future session carries
    // words alone. The page keeps the whole message for the next turn.
    if (images.length && (run?.request !== request || run.parent || run.several || run.turn.asked_note_id === id
        || !["chatgpt", "claude", "gemini"].includes(run.provider))) return false;
    if (!fromAgent && run?.request !== request) return this.helpers.heard(chatId, request, { id, text, dictated });
    if (!run || run.request !== request || run.stopping) return false;
    if (!fromAgent && run.turn.asked_note_id === id) return run.turn.question === text;
    if (run.several) return this.several.note(run, id, text, dictated);
    if (run.apart) return false;
    if (run.notes.has(id) && run.notes.get(id).text !== text) return false;
    const files = images.map(({ id, name, mime, size }) => ({ id, name, mime, size }));
    if (run.notes.has(id) && JSON.stringify(run.notes.get(id).files || []) !== JSON.stringify(files)) return false;
    // Before dispatch Claude could take a note for the first question. After
    // dispatch, a later note must not pass one still waiting for the first event.
    const queued = !letter && [...run.notes.values()].some((note) => note.early && !note.letter);
    const ready = run.session && run.sentAt && !queued;
    if (files.length && !ready && !run.notes.has(id)) return false;
    const waiting = { id, text, ...(dictated ? { dictated } : {}), ...(fromAgent ? { from_agent: true, ...(from ? { from_helper: from.title } : {}) } : {}) };
    if (files.length) waiting.note_files = files;
    // The same note again: its first delivery decides, however that went.
    if (letter && !run.notes.has(id)) {
      const note = { text, read: false, early: true, fromAgent, letter, from, sent: Promise.resolve(true) };
      run.notes.set(id, note);
      if (ready) this.deliver(run, id, note);
    } else if (!run.notes.has(id) && !ready) {
      // Nobody can read it yet. It stands in the turn until the provider program is there.
      const before = run.turn.unread_notes;
      run.turn.unread_notes = [...before || [], waiting];
      if (!this.saveNow(run)) {
        // Not on the disk, so not taken: the page still has it.
        if (before) run.turn.unread_notes = before;
        else delete run.turn.unread_notes;
        return false;
      }
      run.notes.set(id, { text, dictated, read: false, early: true, fromAgent, from, sent: Promise.resolve(true) });
    } else if (!run.notes.has(id)) {
      const note = { text, dictated, read: false, fromAgent, from, ...(files.length ? { files } : {}) };
      run.notes.set(id, note);
      note.sent = run.session.note(id, heardWords(text, dictated), { personal: !fromAgent, ...(files.length ? { images } : {}) }).catch(() => false).then((sent) => {
        if (sent) this.given(run, note);
        if (note.read) return true;
        if (!sent || run.over) return false;
        run.turn.unread_notes = [...run.turn.unread_notes || [], waiting];
        this.saveNow(run);
        return true;
      });
    }
    return run.notes.get(id).sent;
  }

  /** Something the model should know between its steps, from this program itself. A waiting for helpers goes on, for it is no reason to end it. */
  tell(run, text) {
    const id = randomBytes(6).toString("hex");
    if (!run.session || run.paused || !run.sentAt) return;
    run.notes.set(id, { text, read: false, app: true, fromAgent: true, woke: true, sent: run.session.note(id, text).catch(() => false) });
  }

  passOnEarly(run) {
    for (const [id, note] of run.notes) {
      if (!note.early) continue;
      if (note.letter) {
        this.deliver(run, id, note);
        continue;
      }
      note.early = false;
      const { text, dictated } = run.turn.unread_notes?.find((one) => one.id === id) || {};
      if (text) note.sent = run.session.note(id, heardWords(text, dictated), { personal: !note.fromAgent }).then((sent) => { if (sent) this.given(run, note); }).catch(() => {}).then(() => true);
    }
  }

  /** A rejected note can go through on the next provider event or after a short delay. */
  async deliver(run, id, note) {
    clearTimeout(note.retry);
    note.early = false;
    const sent = await run.session.note(id, note.text).catch(() => false);
    if (sent) {
      this.letters?.receipt(id, "handed_at");
      this.given(run, note);
    } else if (!note.read && !run.over && !run.stopping) {
      note.early = true;
      // Some providers cannot take a note until the first turn id arrives.
      // A long step may produce no further events to trigger passOnEarly.
      note.delay = Math.min(15_000, (note.delay || 500) * 2);
      note.retry = setTimeout(() => {
        if (note.early && !note.read && !run.over && !run.stopping && !run.paused && run.session && run.sentAt
            && this.letters?.kept.has(id)) this.deliver(run, id, note);
      }, note.delay).unref();
    }
  }

  /** The provider program has it. A model that waits for its helpers would read it only when all of them are over, so the waiting ends. */
  given(run, note) {
    note.given = true;
    this.helpers.written(run);
  }

  /** Resolves to whether the note is read at once: what runs is broken off for it. Helpers go on. */
  async hurry(chatId, id) {
    const run = this.running.get(chatId);
    if (run?.several) return this.several.hurry(run, id);
    const note = run?.notes.get(id);
    if (!note || !await note.sent) return false;
    if (note.read || note.woke) return true;
    if (note.withdrawing || note.early) return false;
    note.hurried = true;
    note.hurried = Boolean(await run.session?.hurry?.(id));
    return note.hurried;
  }

  /**
   * Takes back what the person wrote into a running answer. Resolves to whether
   * nobody reads it any more, and never to true for one the model has read. One
   * that never came here is taken back as well, also after the answer's end.
   */
  async withdraw(chatId, request, id) {
    const helper = this.helpers.of(chatId)?.one;
    while (helper?.waking) await helper.waking;
    const run = this.running.get(chatId);
    // A helper that was over goes on with it already. A note redirected
    // into an ongoing turn can still be taken back from that turn.
    if (helper?.mail.has(id)) return false;
    request = helper?.forwarded?.get(`${request} ${id}`) || request;
    const note = this.knowsNote(chatId, request, id) ? run.notes.get(id) : null;
    if (!note) {
      const saved = this.helpers.receipt(chatId, request, id);
      if (saved && !saved.waiting) return false;
      return this.leftOver(chatId, saved?.turn.client_request_id || request, id);
    }
    if (note.fromAgent) return false;
    note.withdrawing ||= this.taking(run, id, note).finally(() => { note.withdrawing = null; });
    return note.withdrawing;
  }

  async taking(run, id, note) {
    await note.sent;
    if (run.over) return this.leftOver(run.chat, run.request, id);
    if (note.read || note.hurried) return false;
    const given = note.early || (run.several ? await this.several.withdraw(run, id, note) : await run.session?.withdraw?.(id));
    if (run.over) return this.leftOver(run.chat, run.request, id);
    if (!given || note.read) return false;
    run.notes.delete(id);
    this.questions.unsaid(run.chat, id);
    this.drop(run.turn, id);
    this.saveNow(run);
    return true;
  }

  drop(turn, id) {
    const left = (turn.unread_notes || []).filter((other) => other.id !== id);
    if (left.length) turn.unread_notes = left;
    else delete turn.unread_notes;
  }

  /** The answer is over, and what nobody read stands in its turn. */
  leftOver(chatId, request, id) {
    const turn = this.store.findTurn(chatId, turnId(chatId, request));
    if (turn?.agent_activity.some((item) => item.from_user && item.id.endsWith(`/note-${id}`))) return false;
    if (turn?.unread_notes?.some((note) => note.id === id)) {
      this.drop(turn, id);
      this.store.saveTurn(turn);
    }
    return true;
  }

  /** Returns what is known of the note, such as that the agent wrote it, which is so only in a helper's chat. */
  delivered(run, id) {
    const note = run.notes.get(id);
    if (note) note.read = true;
    this.questions.read(run.chat, id);
    this.drop(run.turn, id);
    if (run.parent?.one.own) this.several.read(run.parent.run, id);
    return note || {};
  }

  knowsNote(chatId, request, id) {
    const run = this.running.get(chatId);
    if (!run?.notes.has(id)) return false;
    if (run.request === request) return true;
    // A second window can still show a previous round. Route its action
    // through the live provider too, never just edit a pending turn on disk.
    return Boolean(run.parent && !run.parent.one.own && this.store.get(chatId)?.turns.includes(turnId(chatId, request)));
  }

  /** This program is closing: what still runs is recorded as cut off, with the text it has. Resolves when no provider program is left. */
  async shutdown() {
    this.shut = true;
    this.naming?.close();
    this.suggesting?.close();
    clearTimeout(this.looking);
    // One that is still opening its program belongs to nobody yet: `ask` lets go of it.
    const opening = [...this.running.values()].filter((run) => !run.entry && !run.leave && !run.apart).map((run) => run.finished);
    // Helpers first, so that the turn they belong to says of them what they say themselves.
    for (const run of [...this.running.values()].sort((a, b) => Number(Boolean(b.parent)) - Number(Boolean(a.parent)))) {
      if (run.leave) run.leave();
      else {
        run.halt();
        this.end(run, { k: "failed", code: run.stopping || "interrupted" });
      }
    }
    this.closeWarm();
    const setups = this.setups?.close();
    this.toolbox.close();
    await setups;
    await Promise.all(opening);
    while (this.leaving.size) await Promise.all(this.leaving);
  }
}
