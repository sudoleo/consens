/**
 * The chat in which the person has a project coordinated (docs/connect.md
 * "Koordinierender Chat"). Its AI begins other chats of the project with a task
 * each (`start_chat`, chats_tool.mjs), writes to them, and hears of itself how
 * their answers ended.
 *
 * What it begins is an ordinary chat of the person's, in the same list, with
 * the same queue for the project folder, questions, Stop, reviewer and copies.
 * It works in its own copy of the project, so nobody waits for the folder, and
 * what it made goes into the project by itself once its answer is over
 * (`bring`, projects.mjs `deliver`). Only that happens one after another. A
 * place that both sides changed goes back to the chats: the task puts the two
 * together in its copy.
 *
 * It never has more than the chat that began it: neither more access nor Full
 * auto, and until the person writes there themselves it loses what that one
 * loses (`follow`). It has no `start_chat` of its own.
 *
 * The coordinating chat does no work in the project folder. It may read there
 * and works in a folder of its own, so it can answer while others are at work
 * and overwrites nothing of theirs (runs.mjs `folder`, `reads`). On the whole
 * computer it can begin without a folder and set it once it found it
 * (folder_tool.mjs). Until then its tasks have only their own.
 *
 * What comes back is a letter of the app (letters.mjs): how the answer ended,
 * what a reviewer said and its text. A chat owes one (`owes`) from the moment
 * the coordinating chat gave it something until its answer to that is over.
 * Nothing goes round for ever: from the person's last message on it may begin
 * MOST_STARTED chats and be woken MOST_WOKEN times. What comes after that waits
 * for the person's next message.
 *
 * The pages show the tasks of one order together (static/js/order-tasks.js).
 * An order is a message of the person's from which tasks came, and its id the
 * turn that gave the first of them. A chat names the orders it works for
 * (`serves`), the coordinating one their words (`orders`). What a task tells
 * while it works (`post_update`, chats_tool.mjs) stands at it as `updates`,
 * what the person answered its questions as `decided`.
 */
import { randomBytes } from "node:crypto";

import { publicProject } from "./access.mjs";
import { agree } from "./agreed.mjs";
import { brings } from "./combine.mjs";
import { FAILURES, leftIn, taskMeta } from "./frames.mjs";
import { carries } from "./letters.mjs";
import { pictureOf } from "./picture_file.mjs";
import { nameOf } from "./names.mjs";
import { planModel } from "./providers/catalog.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { deriveTitle } from "./store.mjs";
import { namedPictures } from "./worklog.mjs";

export const MOST_STARTED = 20;
export const MOST_WOKEN = 20;
const TASK_CHARS = 30_000;
/** Of an answer that comes back. `read_chat` returns all of it. */
const RESULT_CHARS = 8000;
/** So long a result waits for a check at consens: the page that sees the answer end begins it, and there may be none, or it is closed meanwhile. */
const CHECK_BEGINS = 60_000;
const CHECK_TAKES = 15 * 60_000;
/** Letters a chat may still have to answer. */
const OWED = 20;
/** So far back the answer to one is looked for: the person writes there while its check still runs. */
const LOOKED = 20;
/** Orders a coordinating chat names, and those a chat may work for. */
const ORDERS = 20;
const ORDER_CHARS = 200;
/** Pictures of a task the pages show, the newest ones, and those the AI hears the names of. */
const PICTURES = 40;
const PICTURES_NAMED = 12;
/** What a task tells the person while it works, the newest ones. */
const UPDATES = 12;
export const UPDATE_CHARS = 400;
/** What the person answered it, the newest of it, for the row it has in the project chat. */
const DECIDED = 5;
const DECIDED_CHARS = 600;
/** File names one report has. */
const NAMED = 12;

/** Where a chat can coordinate: over a folder of the person's, or on the whole computer, where it finds that folder itself or each task has one of its own. */
export const leads = (place) => Boolean(place?.path) || place?.access === "all";

/** Why a task began nothing, for the AI. */
const REFUSED = {
  busy: "this computer has as many chats at work as it takes; one has to end first",
  limit_reached: "the limit of that plan is reached",
  signed_out: "that plan is not signed in on this computer",
  disk_full: "there is too little space on this computer",
  folder_gone: "the project folder is not there",
  cancelled: "this answer is being stopped",
};
export const PAUSED = "The work was paused.";

/** The answer as the person reads it where it came back to. */
const shortened = (text = "") => (text.length > RESULT_CHARS ? `${text.slice(0, RESULT_CHARS).toWellFormed()} […]` : text);

/** What the person asked for, as the name of the order. */
const worded = (text) => ({ text: text.replace(/\s+/g, " ").trim().slice(0, ORDER_CHARS).toWellFormed() });

/** When one ended that this program broke off, nobody knows. */
const ended = (turn) => Date.parse(turn?.error_code === "interrupted" ? turn.created_at : turn?.completed_at || turn?.failed_at) || 0;

export class Coordination {
  /**
   * `go(chat, body, right)` as in letters.mjs, `file(chat, of)` tells consens
   * that a chat belongs beside another one there. `vacate(chat)` ends what
   * still stands ready in a chat's copy, `lived(chat)`: a program of the
   * project runs there, so the copy stays.
   */
  constructor({ runs, access, providers, letters, go, tell, file = () => {}, vacate = async () => {}, lived = () => false, log = () => {}, begins = CHECK_BEGINS }) {
    Object.assign(this, { runs, store: runs.store, access, providers, letters, go, tell, file, vacate, lived, log, begins });
    this.timers = new Map();
    /** Tasks whose changes are being brought into the project right now. */
    this.bringing = new Set();
    /** What is only counted goes one after the other: each means reading a whole project, and a start can find many. */
    this.counting = Promise.resolve();
    this.store.onFile = (id, file, bytes) => this.pictured(id, file, bytes);
  }

  /** Every chat that this one began. */
  begunBy(id) { return [...this.store.chats.values()].filter((chat) => chat.started_by?.chat === id); }

  /**
   * What a message changes in the chat that coordinates: the person's own, or
   * one at its time, opens a new count and is a new order, unless it lets the
   * answer before go on. What comes of a result belongs to the order that had
   * asked for it, what another chat wants is one of its own. An answer that
   * goes on by itself changes nothing.
   */
  counted(chat, { letters, goesOn, resume, question }) {
    if (!chat.coordinates || goesOn) return {};
    const { woken = 0, order } = chat.spree || {}, own = worded(question);
    if (!letters) return { spree: { started: 0, woken: 0, order: (resume && order) || own } };
    // Another project chat may have written: what its order is called is nothing here.
    const served = letters.map(({ from }) => this.store.known(from.chat)).filter((one) => one?.started_by?.chat === chat.id).map(({ serves }) => serves?.at(-1)).findLast(Boolean);
    const known = served ? chat.orders?.find(({ id }) => id === served) || { id: served, text: "" } : letters.some(({ kind }) => kind === "report") && order;
    return { spree: { ...chat.spree, woken: woken + 1, order: known || own } };
  }

  /** What the person writes into an answer that works on something from before is an order of its own from then on. The count stays: nobody has to wait for more. */
  added(run, text) {
    const chat = this.store.get(run.chat);
    if (!chat?.coordinates || !text || !chat.spree?.order?.id || chat.spree.order.id === run.turn.id) return;
    this.store.keep({ ...chat, spree: { ...chat.spree, order: worded(text) } });
    this.runs.tasks.listed(run.chat);
  }

  /** The order for which this answer of the coordinating chat gives a task. */
  orderOf(run) { return this.store.get(run.chat).spree?.order?.id || run.turn.id; }

  /** A chat has a task of that order now. */
  gave(run, id) {
    const main = this.store.get(run.chat), order = this.orderOf(run);
    if (!main.orders?.some((one) => one.id === order)) {
      const named = { id: order, text: main.spree?.order?.text || "" };
      this.store.keep({ ...main, spree: { started: 0, woken: 0, ...main.spree, order: named }, orders: [...(main.orders || []), named].slice(-ORDERS) });
      this.runs.tasks.listed(run.chat);
    }
    const chat = this.store.get(id);
    if (chat.serves?.at(-1) !== order) this.store.keep({ ...chat, serves: [...(chat.serves || []).filter((one) => one !== order), order].slice(-ORDERS) });
    this.runs.tasks.listed(id);
  }

  /** A picture that a task shows: its entry names it, so that the pages show it with the order as well. What the browser saw on the way is none. */
  pictured(id, { id: file, kind, mime, size, width, height, turn_id: turn, origin }, bytes) {
    const chat = this.store.known(id);
    if (!chat?.started_by || !["vm_file", "made_image"].includes(kind) || !mime?.startsWith("image/")) return;
    const known = width && height ? { width, height } : pictureOf(bytes);
    if (!known) return;
    const one = { id: file, width: known.width, height: known.height, size, title: origin?.caption || "", turn, ...(mime === "image/svg+xml" ? { svg: true } : {}) };
    // Shown once more in a later sentence it has a new name and is still the same.
    const others = (chat.pictures || []).filter((other) => ["width", "height", "size"].some((name) => other[name] !== one[name]));
    this.store.keep({ ...chat, pictures: [...others, one].slice(-PICTURES) });
    this.runs.tasks.listed(id);
  }

  /** What the AI hears of them. A name works in every chat of this computer (shown.mjs `elsewhere`). */
  static picturesTold({ pictures = [] } = {}) {
    return pictures.length ? `Pictures it has shown, the newest last. Written the same way here, the person sees them here:${namedPictures(pictures.slice(-PICTURES_NAMED))}` : "";
  }

  /** The tasks that came of an order of this chat, in the order they were begun. */
  tasksOf(id, order) {
    return this.begunBy(id).filter(({ serves }) => serves?.includes(order)).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)).map((chat) => ({ id: chat.id, title: chat.title, ...taskMeta(chat) }));
  }

  /** Whether the person has to say something before anything more begins in that chat by itself. */
  tired(id) { return (this.store.known(id)?.spree?.woken || 0) >= MOST_WOKEN; }

  /** The task as a whole, checked before anything begins, or the reason why not as text. */
  read(run, input) {
    const title = deriveTitle(typeof input.title === "string" ? input.title : "");
    const task = typeof input.task === "string" ? input.task.trim() : "";
    if (!title || !task) return "`title` and `task` are both needed.";
    if (task.length > TASK_CHARS) return `\`task\` is longer than ${TASK_CHARS} characters.`;
    if (input.own_copy !== undefined && typeof input.own_copy !== "boolean") return "`own_copy` must be true or false.";
    if ((this.store.get(run.chat).spree?.started || 0) >= MOST_STARTED) return `${MOST_STARTED} chats were started here since the person's last message. More can begin after their next one.`;
    const wish = input.model === undefined ? "" : String(input.model);
    return { title, task, wish, effort: input.effort, reason: input.reason, apart: input.own_copy !== false };
  }

  /** Whether one more copy can be made. An old one that nobody needs makes way for it. */
  async room() {
    const { projects } = this.runs;
    // One round of `tidy` need not have made the room this asks for.
    if (projects.full === "copies_full") await this.cleaning;
    if (projects.full === "copies_full") await this.cleared(() => projects.spare((id) => this.rests(id), (id) => this.vacate(id)));
    return !projects.full;
  }

  /** Whether nothing of a chat is at work, begins, or stands ready in its copy. */
  rests(id) {
    const { projects } = this.runs;
    return !this.runs.of(id).length && !this.runs.going.has(id) && !this.bringing.has(id) && !this.timers.has(id) && !this.lived(id) && !this.runs.undo.at(id) && !projects.replacing.has(id) && !this.store.get(id)?.running
      && !this.runs.stoppingIn(this.store.get(id)?.twin?.folder);
  }

  /** Copies are looked through once at a time: whoever asks meanwhile waits for that. */
  cleared(work) {
    this.cleaning ??= work()
      .catch((error) => this.log("copy_failed", { error: error.code || error.name }))
      .finally(() => { this.cleaning = null; });
    return this.cleaning;
  }

  /** Lets go the copies of chats that have rested long enough. */
  tidy() { return this.cleared(() => this.runs.projects.outdated((id) => this.rests(id), (id) => this.vacate(id))); }

  /** What a task says to the person while it works, with the pictures it shows for that. */
  posted(id, text, pictures) {
    const chat = this.store.known(id);
    if (!chat?.started_by) return;
    const one = { id: randomBytes(6).toString("hex"), at: new Date().toISOString(), text: text.slice(0, UPDATE_CHARS).toWellFormed(), ...(pictures.length ? { pictures } : {}) };
    this.store.keep({ ...chat, updates: [...(chat.updates || []), one].slice(-UPDATES) });
    this.runs.tasks.listed(id);
  }

  /** What the person answered a task: it stands with the task in the chat that gave it (order-tasks.js). A yes to a command or an address is no such answer. */
  decided(id, { id: hold, kind, request, choices = [] }, { action, choice, choices: several, text }) {
    const chat = this.store.known(id);
    if (!chat?.started_by || kind !== "ask") return;
    const answer = action === "choose" ? (Array.isArray(several) ? [...new Set(several)] : [choice]).map((index) => choices[index]).filter(Boolean).join(", ") : action === "steer" ? String(text).trim() : "";
    if (!answer) return;
    const one = { id: hold, at: new Date().toISOString(), question: request.slice(0, DECIDED_CHARS).toWellFormed(), answer: answer.slice(0, DECIDED_CHARS).toWellFormed() };
    this.store.keep({ ...chat, decided: [...(chat.decided || []), one].slice(-DECIDED) });
    this.runs.tasks.listed(id);
  }

  /** Which model a task gets. The one place that decides it, right before its chat begins. */
  model(run, { wish, effort, reason }) {
    const { selection } = run.turn.agent_settings, { balancer, helpers } = this.runs;
    const named = balancer ? balancer.wish(wish) : wish;
    // Nobody waits for a task, so one that finds every plan used up begins with the first that is free again.
    const balanced = balancer?.handed(run, { model: named, level: effort });
    if (balanced?.ask) return { wrong: `${balanced.ask} Nothing was started.` };
    const modelId = balanced?.model_id || named || selection.model_id;
    const { provider, model } = planModel(modelId);
    const refusal = balanced ? balanced.refusal : helpers.refusal(provider, model);
    if (refusal) return { refusal, name: modelId.slice(0, 100) };
    const barred = !balanced && balancer?.barred(run, modelId);
    if (barred) return { wrong: `${barred} Models right now: ${helpers.models()}.` };
    const thinks = helpers.thinks(modelId, balanced ? balanced.reasoning_effort : effort, run.turn.agent_settings, !named);
    if (typeof thinks === "string") return { wrong: thinks };
    return { provider, model_id: modelId, reasoning_effort: thinks.effortId, who: balanced ? balanced.who : balancer?.pledge(provider) || "", balance: balanced?.balance || (named && balancer?.chosen(modelId, this.providers.label(provider, model), reason)) || null };
  }

  /** Begins a chat with a task. Resolves to it, or to `{ refused }`, and then nothing is left of it. */
  async start(run, input) {
    if (this.runs.balancer?.on) await this.runs.balancer.look();
    if (run.stopping || run.over) return { refused: "This answer is being stopped." };
    // From here to the count nothing waits, or calls made at once would begin more than they may.
    const read = this.read(run, input);
    if (typeof read === "string") return { refused: read };
    const { title, task, wish } = read;
    const chosen = this.model(run, read);
    if (chosen.wrong) return { refused: chosen.wrong };
    if (chosen.refusal) return { refused: `"${chosen.name}" cannot be used: ${REFUSED[chosen.refusal] || FAILURES[chosen.refusal] || "it is not available"}. Models right now: ${this.runs.helpers.models()}.` };
    const { chat: from, place, device, timezone = "" } = run;
    const { provider: reader } = planModel(this.store.get(from).check?.model_id);
    // Several can be asked for at once, so each counts before anything is waited for.
    this.count(from, 1);
    const refuse = (refused) => { this.count(from, -1); return { refused }; };
    const agreed = await agree(this.providers, { plans: [...new Set([chosen.provider, reader].filter(Boolean))], path: place.path });
    const halted = () => (run.stopping || run.over || !this.store.known(from) ? "This answer is being stopped." : run.paused ? PAUSED : "");
    if (halted()) return refuse(halted());
    if (!agreed.who[chosen.provider] || agreed.who[chosen.provider] === UNKNOWN) return refuse("Nobody can say right now who is signed in with that plan.");
    // The yes to balancing was for one account of each plan, and `agree` has just looked who is there now.
    if (chosen.who && agreed.who[chosen.provider] !== chosen.who) return refuse("Somebody else may be signed in with that plan now.");
    const direct = place.path && !run.fixedPermissions && !run.tamed && this.access.originalToken(place.id);
    if (place.path && !read.apart && !direct) return refuse("Only the person can allow work in the original in this project’s Full Auto menu. Use a copy.");
    const apart = Boolean(place.path) && read.apart && (this.runs.atWork(place.path) && this.runs.projects.copies.roomy() || await this.room());
    if (halted()) return refuse(halted());
    // Waiting for the project's own folder would let the task write into it, and nobody asked for that.
    if (place.path && read.apart && !apart) return refuse(this.runs.projects.full === "disk_full" ? "this computer has too little free space for one more worktree" : "there is no room for another copy. The person can merge or discard some.");
    const main = this.store.get(from);
    const auto = this.runs.freeIn(run);
    const right = { access: place.access, device, auto, consent: 2, connection: this.access.device };
    const { path: _path, ...project } = place;
    const chat = this.store.create({ title });
    const letter = { id: randomBytes(6).toString("hex"), kind: "task", to: chat.id, from: { chat: from, title: main.title || "" }, text: task, at: Date.now(), right };
    this.store.save({
      ...chat, title_source: "generated", project, guide: main.guide, ...(auto ? { keyed: true, allowed: this.runs.withAuto(undefined, (main.allowed.auto || main.allowed.follow).device, Boolean(main.allowed.follow)) } : main.autoOff || run.fixedPermissions ? { autoOff: true } : {}),
      check: reader && [undefined, UNKNOWN].includes(agreed.who[reader]) ? undefined : main.check, ...(apart || !place.path ? { isolated: true } : {}), started_by: { chat: from, wish, brings: true, ...(direct ? { direct } : {}) }, serves: [this.orderOf(run)], owes: [{ to: from, right, timezone, letters: [letter.id] }],
    });
    let code;
    try {
      code = await this.go(chat.id, {
        chat_id: chat.id, client_request_id: `task-${letter.id}`, question: task, timezone, model_id: chosen.model_id, reasoning_effort: chosen.reasoning_effort,
        project: { id: place.id, access: place.access }, ...(apart ? { own_copy: true } : {}), check: this.store.get(chat.id).check,
      }, { device, signed: true, agreed, still: () => !halted(), letters: [letter], tamed: !auto, balance: chosen.balance });
    } catch (error) {
      code = error.code || "program_error";
    }
    if (code) {
      // Whatever ended before its first word would only stand in the list as an empty chat.
      if (!this.store.known(chat.id)?.turn_count) this.store.delete(chat.id);
      return refuse(halted() || `${REFUSED[code] || FAILURES[code] || "It could not begin"}`.replace(/\.$/, ""));
    }
    this.gave(run, chat.id);
    this.place(chat.id);
    return { chat: chat.id, title, label: this.providers.label(chosen.provider, planModel(chosen.model_id).model), apart };
  }

  count(id, by) {
    const chat = this.store.get(id);
    if (chat) this.store.keep({ ...chat, spree: { woken: 0, ...chat.spree, started: Math.max(0, (chat.spree?.started || 0) + by) } });
  }

  /** The chat that coordinates writes to another one: the answer to that comes back as well (letters.mjs `send`). */
  owe({ id, to, from, right, timezone, rests }, run) {
    const { letters = [], told } = this.store.get(to).owes?.find((owed) => owed.to === from.chat) || {};
    this.setOwed(to, from.chat, { to: from.chat, right, timezone, letters: [...letters, id].slice(-OWED), ...(told ? { told } : {}) });
    // A chat of the person's own stays that, whoever writes there.
    if (!rests && this.store.get(to).started_by?.chat === from.chat) this.gave(run, to);
  }

  /** What a chat owes the one that is `to`, in place of what stood there; undefined: nothing more. */
  setOwed(id, to, owed) {
    const chat = this.store.known(id);
    const owes = [...(chat.owes || []).filter((one) => one.to !== to), ...(owed ? [owed] : [])];
    this.store.keep({ ...chat, owes: owes.length ? owes : undefined });
  }

  /** Every chat that still has to answer one of these. */
  owing(ids) { return [...this.store.chats.values()].filter(({ owes }) => owes?.some(({ to }) => ids.includes(to))); }

  /** What such a chat still has to answer wakes nobody, all of it or what it owes one of `ids`. */
  hush(id, ids = null) {
    const chat = this.store.known(id);
    if (chat.owes) this.store.keep({ ...chat, owes: chat.owes.map((owed) => (!ids || ids.includes(owed.to) ? { ...owed, quiet: true } : owed)) });
  }

  /**
   * The person says something in a chat themselves. From then on it is theirs
   * and keeps what they gave it; letting an answer go on says nothing new. What
   * comes of it may wake the chat that coordinates again, also after they had
   * stopped the project, but not an answer from before that.
   */
  spoken(chat, resume) {
    return {
      ...(chat.started_by && !chat.started_by.taken && !resume ? { started_by: { ...chat.started_by, taken: true } } : {}),
      ...(chat.owes ? { owes: chat.owes.map(({ quiet, ...owed }) => (quiet && !resume && !owed.told && this.answer(chat, owed.letters) ? { ...owed, quiet } : owed)) } : {}),
    };
  }

  /** What began in a chat that may do less now may do less as well, unless the person took it over. */
  follow(id, change) { for (const chat of this.begunBy(id)) if (!chat.started_by.taken) change(chat.id); }

  /**
   * The answer to the newest of these letters that its model had, or to what it
   * goes on with: `{ turn, position }`. What the person asked there after it is
   * no answer to them. Null: none of them is answered.
   */
  answer(chat, letters) {
    const read = letters.filter((id) => !this.letters.kept.has(id));
    let last = null;
    for (let position = chat.turn_count; read.length && position > Math.max(0, chat.turn_count - LOOKED); position -= 1) {
      const turn = this.store.shown(() => this.store.turn(chat.id, position));
      if (!turn) return null;
      last ||= { turn, position };
      if (read.some((id) => carries(turn, id))) return last;
      if (!turn.resumed && !turn.repeats) last = null;
    }
    return null;
  }

  /** How long the check of an answer at consens may still be waited for, in milliseconds. */
  checking({ status, agent_settings: settings, agent_review: review, completed_at: ended }) {
    if (status !== "completed" || settings.check !== "consens" || (review && review.status !== "running")) return 0;
    return Math.max(0, Date.parse(review?.created_at || ended) + (review ? CHECK_TAKES : this.begins) - Date.now()) || 0;
  }

  /** An answer, or the check of one, is over. Whoever was at work in the project folder may have kept something out of it. */
  ended({ chat, parent, side }) {
    if (parent || side) return;
    this.settle(chat);
    for (const { id, brought } of [...this.store.chats.values()]) if (id !== chat && brought?.state === "waits") this.settle(id);
  }

  /** The last answer in a copy whose changes have to be brought over, or counted where only the person brings them (projects.mjs `keepsBack`), or null. A stopped or broken one goes nowhere by itself: half of the work is not what anybody asked for. */
  fresh(id) {
    const chat = this.store.known(id);
    // Of a worktree it is only looked at how it stands.
    const { projects } = this.runs;
    if (!(projects.keepsBack(chat) || (brings(chat) && (projects.planted(chat.twin.id) || projects.brings(chat)))) || chat.archived_at || !chat.turn_count) return null;
    const turn = this.store.shown(() => this.store.turn(id, chat.turn_count));
    if (turn?.status !== "completed") return null;
    return (projects.keepsBack(chat) ? chat.left?.turn !== turn.id : chat.brought?.turn !== turn.id || chat.brought.state === "waits") ? turn : null;
  }

  /** Brings what a task made into the project. True while that is under way: what it owes is told when it is known where the changes are. */
  bring(id, turn) {
    if (this.bringing.has(id)) return true;
    if (!turn) return false;
    const { brought } = this.store.known(id), waited = brought?.turn === turn.id;
    const { projects, undo } = this.runs;
    // Already told that it waits, and it still does.
    if (waited && projects.there(id) && this.runs.atWork(projects.project(id))) return false;
    this.bringing.add(id);
    const over = (found) => {
      this.bringing.delete(id);
      const chat = this.store.known(id);
      if (!chat || this.runs.shut) return;
      const tell = waited ? brought.tell : undefined;
      this.store.keep({ ...chat, ...(found.state === "left" ? { left: { turn: turn.id, files: found.files } } : { brought: { turn: turn.id, ...found, ...(tell && found.state === "waits" ? { tell } : {}) } }) });
      this.runs.tasks.listed(id);
      // Its report has gone out before, so a clash that shows only now is told by itself.
      if (tell && found.clash) this.tellLate(id, tell, turn);
      this.settle(id);
    };
    const deliver = () => projects.deliver(id, { undo }), counts = projects.keepsBack(this.store.known(id));
    (counts ? (this.counting = this.counting.then(deliver, deliver)) : deliver()).then(over, (error) => {
      if (error.code !== "folder_busy") this.log("copy_failed", { chat: id, error: error.code || error.name });
      over(counts ? { state: "left", files: null } : { state: error.code === "folder_busy" ? "waits" : "failed" });
    });
    return true;
  }

  tellLate(id, { to, right, timezone }, turn) {
    const chat = this.store.known(id), known = this.store.known(to);
    if (!known || known.archived_at) return;
    this.letters.report({
      to, from: { chat: id, title: chat.title, position: turn.position, turn_id: turn.id, state: "done" }, right, timezone, text: shortened(turn.assistant_response), report: Coordination.placeTold(chat),
    }).catch((error) => this.log("letters_failed", { chat: to, error: error.code || error.name }));
  }

  /** Where the changes of a task are, for the AI that gave it. */
  static placeTold({ twin, by_hand: byHand, left, brought: known, turns = [] }) {
    if (!twin) return "";
    if (left?.files > 0 && left.turn === turns.at(-1)) return `It worked in its own copy of the project. ${left.files} ${left.files === 1 ? "file" : "files"} it changed there ${left.files === 1 ? "is not in the project until the person takes it" : "are not in the project until the person takes them"} over in that chat. Say so when you tell them of the result. The app shows them "Changes waiting" at this task, and that leads there.`;
    // What was said of an earlier answer does not hold for one that broke off since.
    const brought = known && turns.length && known.turn !== turns.at(-1) ? null : known;
    const names = (all) => `${all.slice(0, NAMED).map(nameOf).join(", ")}${all.length > NAMED ? ` and ${all.length - NAMED} more` : ""}`;
    const { state, files = 0, clash, asks, pushed, branch, commits = 0, open = 0, into } = left?.files === 0 && left.turn === turns.at(-1) ? { state: "none" } : byHand ? {} : brought || {};
    if (state === "merged") return `Its work is merged into ${nameOf(into)} in the project.`;
    if (state === "branch") {
      const made = [commits && `${commits} ${commits === 1 ? "commit" : "commits"}`, open && `${open} ${open === 1 ? "file" : "files"} not committed yet`].filter(Boolean).join(" and ");
      return `It worked in a Git worktree of its own. Its work is on the branch ${branch ? nameOf(branch) : "of that worktree"} (${made}) and not in the project folder: it comes there with a merge, by the person's click in that chat or with \`merge_chat\` when they want it, or through a pull request.`;
    }
    if (state === "none") return "It worked in its own copy of the project and changed nothing there that the project lacks.";
    if (state === "waits") return "It worked in its own copy of the project. Somebody is at work in the project folder itself, so the app brings its changes over by itself once that is over.";
    if (state !== "done" && twin.tree) return "It works in a Git worktree of its own. What it has made there since its last merge is not in the project: it comes there with a merge or through a pull request.";
    if (state !== "done") return "It works in a copy of the project of its own: what it changed there is not in the project until the person takes it over in that chat.";
    return [
      files ? `It worked in its own copy of the project, and the app has brought its changes into the project folder (${files} ${files === 1 ? "file" : "files"}).` : "It worked in its own copy of the project.",
      ...(pushed ? [`What it committed there it has pushed${branch ? ` (its branch is ${nameOf(branch)})` : ""}. The app does not write that into the project folder: it comes there with the next pull.`] : []),
      ...(clash ? [`Not in the project, because the project has other changes at the same places since: ${names(clash)}. Ask that chat with \`message_chat\` (kind=request) to put both together. It is told what the project has, and the app brings the result over by itself.`] : []),
      ...(asks ? [`Not in the project, because the person has to decide it in that chat: ${names(asks)}.`] : []),
    ].join(" ");
  }

  /** Sends what a chat owes once nothing more comes: no answer, no check of it and no order to go on after a limit. `quiet`: nothing is to begin with it. */
  settle(id, quiet = false) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const chat = this.store.known(id), fresh = this.fresh(id);
    if ((!chat?.owes && !fresh) || this.runs.shut || this.runs.running.has(id) || this.runs.of(id).length || this.runs.open(id) === "goes_on") return;
    // Somebody may still find something in it, and then it is mended first.
    const checked = fresh ? this.checking(fresh) : 0;
    if (checked) return void this.timers.set(id, setTimeout(() => this.settle(id, quiet), checked).unref());
    if (this.bring(id, fresh) || !chat.owes) return;
    const waits = chat.owes.map((owed) => this.report(id, owed, quiet)).filter(Boolean);
    if (waits.length) this.timers.set(id, setTimeout(() => this.settle(id, quiet), Math.min(...waits)).unref());
  }

  /** Sends the answer that a chat owes another one. Returns how long its check is still waited for, in milliseconds, if that is what is missing. */
  report(id, owed, quiet) {
    const { to, told, letters, right, timezone } = owed, chat = this.store.known(id);
    if (this.letters.of(id).some(({ from, rests }) => from.chat === to && !rests)) return 0;
    const { turn, position } = this.answer(chat, letters) || {};
    if (!turn || turn.status === "pending" || told === turn.id) return 0;
    const wait = this.checking(turn);
    if (wait) return wait;
    const failed = turn.status === "failed";
    // What broke off can go on by the person's hand. Then its end is worth a word as well.
    const open = failed ? letters : letters.filter((letter) => this.letters.kept.has(letter));
    this.setOwed(id, to, open.length ? { ...owed, letters: open, ...(failed ? { told: turn.id } : {}) } : undefined);
    if (chat.brought?.state === "waits") this.store.keep({ ...this.store.known(id), brought: { ...chat.brought, tell: { to, right, timezone } } });
    const known = this.store.known(to);
    if (!known || known.archived_at) return 0;
    const cancelled = turn.error_code === "cancelled", latest = position === chat.turn_count;
    const state = cancelled ? "The person stopped its answer." : failed ? `Its answer broke off: ${FAILURES[turn.error_code] || "something went wrong."}` : "Its answer is complete.";
    this.letters.report({
      to, from: { chat: id, title: chat.title, position, turn_id: turn.id, state: cancelled ? "stopped" : failed ? "failed" : "done", ...(failed && !cancelled ? { code: turn.error_code } : {}) }, right, timezone,
      text: shortened(turn.assistant_response), report: [
        [state, ...(latest ? [] : ["That chat has gone on since; `read_chat` returns what came of it."]), Coordination.placeTold(chat)].filter(Boolean).join(" "), Coordination.picturesTold(chat), this.tell(turn, position, RESULT_CHARS),
      ].filter(Boolean).join("\n\n"),
      // Found after a restart, it is as old as what had to end before it could be told.
      at: Math.max(ended(turn), Date.parse(turn.agent_review?.completed_at) || 0, latest ? 0 : ended(this.store.shown(() => this.store.turn(id, chat.turn_count)))),
      // After the person's own Stop nothing begins by itself.
      rests: cancelled || quiet || owed.quiet === true,
    }).catch((error) => this.log("letters_failed", { chat: to, error: error.code || error.name }));
    return 0;
  }

  /**
   * Whether the end of an answer is worth a message to the person's devices.
   * What they asked a chat that coordinates to divide up is told once, when all
   * of it is done.
   */
  worthTelling(run) {
    const { chat: id, letters } = run, chat = this.store.known(id);
    // An answer to the person is told of although something they asked for earlier goes on.
    if (chat?.coordinates) return !this.goesOn(id, run, letters ? "" : this.orderOf(run));
    if (!letters) return true;
    // Nobody else tells of it any more.
    const main = chat?.started_by && this.store.known(chat.started_by.chat);
    return Boolean(chat?.started_by && (!main || main.archived_at));
  }

  /** Whether changes of this chat or of what it gave to others wait for the person's click, for the message that it is done. One that the person wrote to is told of before its files are counted. */
  leaves(id) {
    const chat = this.store.known(id);
    return leftIn(chat) || this.begunBy(id).some((one) => !one.archived_at && leftIn(one))
      || (this.runs.projects.keepsBack(chat) && chat.left?.turn !== chat.turns.at(-1) && Boolean(this.store.shown(() => this.store.turn(id, chat.turn_count))?.changes?.files?.length));
  }

  /** Whether something of what a chat gave to others is still being worked on or could wake it, of all or of one `order`. `run`: its own answer that ends just now. */
  goesOn(id, { letters, notes } = {}, order = "") {
    const counts = (chat) => !order || chat?.serves?.includes(order);
    return !this.tired(id) && (this.owing([id]).some((one) => counts(one) && this.comes(one, id))
      || this.letters.of(id).some((one) => !one.rests && counts(this.store.known(one.from.chat)) && !letters?.some((mine) => mine.id === one.id) && !notes?.get(one.id)?.read));
  }

  /** Whether something of what a chat owes that one is still being worked on, its check included. */
  comes(chat, to) {
    const { quiet, told, letters } = chat.owes.find((owed) => owed.to === to);
    if (quiet || !(this.runs.of(chat.id).length || this.timers.has(chat.id) || this.bringing.has(chat.id))) return false;
    // What broke off was told already, and the person has asked something of their own there since.
    return !told || letters.some((id) => this.letters.kept.has(id)) || this.answer(chat, letters)?.turn.id !== told;
  }

  /**
   * The person stops a whole project: these chats and what they began, an
   * answer elsewhere that only their messages began included. First those that
   * coordinate, so that nothing new begins while the others end.
   * What is on its way between them, from them to another chat or back from one,
   * and what ends only after this, wakes nobody.
   */
  stop(ids) {
    const all = [...new Set(ids.flatMap((id) => [id, ...this.begunBy(id).map((chat) => chat.id)]))].filter((id) => this.store.known(id));
    all.sort((a, b) => Number(Boolean(this.store.known(b).coordinates)) - Number(Boolean(this.store.known(a).coordinates)));
    for (const { id } of this.owing(all)) this.hush(id, all);
    for (const id of all) {
      this.hush(id);
      this.letters.halt(id);
    }
    const stopped = all.filter((id) => {
      const waited = Boolean(this.runs.later?.of(id));
      this.runs.later?.withdraw(id);
      return this.runs.of(id).map(({ request }) => this.runs.stop(id, request)).some(Boolean) || waited;
    });
    for (const { chat, request, letters, notes } of [...this.runs.running.values()]) {
      const theirs = letters?.length && letters.every(({ from, kind }) => kind !== "report" && all.includes(from.chat)) && ![...notes.values()].some(({ fromAgent }) => !fromAgent);
      if (theirs && !all.includes(chat) && this.runs.stop(chat, request)) stopped.push(chat);
    }
    for (const id of all) this.letters.rest(id);
    return stopped;
  }

  /** Into the project at consens in which the chat that began it stands. Said again until consens has it. */
  place(id) {
    const chat = this.store.known(id);
    if (chat?.started_by && !chat.started_by.placed) this.file(id, chat.started_by.chat);
  }

  placed(id) {
    const chat = this.store.known(id);
    if (chat?.started_by) this.store.keep({ ...chat, started_by: { ...chat.started_by, placed: true } });
  }

  /** The line to consens is there. */
  linked() { for (const { id } of [...this.store.chats.values()].filter((chat) => chat.started_by && !chat.started_by.placed)) this.place(id); }

  /** When this program starts: an answer ended with it, or a chat had nothing said in it yet. */
  recover() {
    for (const chat of [...this.store.chats.values()]) {
      if (chat.started_by && !chat.turn_count && !this.runs.running.has(chat.id)) this.store.delete(chat.id);
      else if (chat.owes || chat.started_by || chat.apart === "automatic") this.settle(chat.id);
    }
  }

  /** The project folder a coordinating chat may read, "" for any other one. */
  static folder(chat, place) { return chat?.coordinates && publicProject(chat).access !== "own" ? place?.path || "" : ""; }
}
