/**
 * What the page may ask of this computer. Its own list of methods and paths:
 * whatever the server lets through, anything else is 404 here.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LEVELS, OWN, Refusal, above, keyed, publicProject } from "./access.mjs";
import { Branches } from "./branch.mjs";
import { Carried, left, readCarried } from "./carried.mjs";
import { ownWords } from "./checks.mjs";
import { leads } from "./coordinate.mjs";
import { branchOf, folderIcon, showFolder } from "./folder.mjs";
import { FAILURES, bookmarkMeta, chatMeta, finalFrame, publicReview, publicTurn, turnId } from "./frames.mjs";
import { pageOf, said } from "./guide.mjs";
import { isKept } from "./kept.mjs";
import { look as backups, open as openBackups } from "./recovery.mjs";
import { noSpace } from "./paths.mjs";
import { namedFile } from "./named.mjs";
import { Opened } from "./opened.mjs";
import { Objections } from "./objections.mjs";
import { validEffort, validModel } from "./policy.mjs";
import { pictureOf } from "./picture_file.mjs";
import { plainText, sumOf } from "./proof.mjs";
import { namedModels } from "./consens_helpers.mjs";
import { PROVIDERS, planModel } from "./providers/catalog.mjs";
import { COMMIT } from "./repository.mjs";
import { resumable } from "./resume.mjs";
import { MOST_ANSWERS, undecided } from "./several.mjs";
import { REVIEWED_CHARS, reviewMaterial } from "./review.mjs";
import { withoutSecrets } from "./secrets.mjs";
import { answerable, readAnswers } from "./questions.mjs";
import { Shortening } from "./shorten.mjs";
import { Whole } from "./whole.mjs";
import { ID, deriveTitle, sessionsOf } from "./store.mjs";
import { newsOf } from "./tasks.mjs";
import { MAX_FILE, fileName, removeEmptyWorkspace, typeOf } from "./workspace.mjs";

export const JSON_LIMIT = 1024 * 1024;
const KEY = /^[0-9a-f]{32}$/;
const TOOL = /^[0-9a-f]{12}$/;
/** A task or a run of another app, as schedules.mjs names them. */
const RUN = /^[0-9a-f]{16}$/;
const ACTIONS = ["continue", "always", "deny", "choose", "steer"];
const REQUEST = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NOTE = /^[0-9a-f]{12,32}$/;
const QUESTION_CHARS = 200_000;
const NOTE_CHARS = 4000;
const NOTES = 20;
const FILES = 5;
/** More than a project can have at work at once. */
const MOST_STOPPED = 200;
/** As many as the list below an answer can name. */
const MOST_PATHS = 200;
/** Names of files in a body, or none at all. */
const named = (paths) => paths === undefined || (Array.isArray(paths) && paths.length > 0 && paths.length <= MOST_PATHS && paths.every((name) => typeof name === "string"));

// Older pages infer success from a positive total with zero failures and zero pending checks.
function publicPull(pull) {
  const checks = pull?.checks;
  if ((!checks?.cancelled && !checks?.unclear && !checks?.approval) || checks.failed || checks.open) return pull;
  // Pages that understand reported but not approval require an explicit zero for unclear to say "passed".
  const visible = { ...checks, reported: checks.total, total: 0 };
  if (checks.approval && !checks.unclear) delete visible.unclear;
  return { ...pull, checks: visible };
}

const json = (status, value) => ({ status, type: "application/json", body: JSON.stringify(value) });
const success = (value) => json(200, { status: "success", ...value });
const refuse = (status, code, error, extra = {}) => json(status, { error: error || FAILURES[code] || code, code, ...extra });
const reviewed = (turn, extra = {}) => json(200, { chat_id: turn.chat_id, turn_id: turn.id, review: turn.agent_review ? publicReview(turn) : null, ...extra });
const stale = () => refuse(409, "not_resumable", "This answer has gone on already.", { recoverable: false });
const broken = () => refuse(409, "chat_damaged", "A file of this chat is damaged. It can still be read, but nothing goes on in it.");
const missing = () => refuse(404, "chat_not_found", "Chat not found");
const belongs = () => refuse(409, "helper_chat", "This chat belongs to an answer in another one.");

const page = (query, standard, most) => {
  const limit = Number(query.get("limit") || standard);
  return { cursor: query.get("cursor") || "", limit: Number.isInteger(limit) ? Math.min(most, Math.max(1, limit)) : standard };
};

export class Api {
  /** `terminal`: nobody sees a window here, so a question names the command that answers it. */
  constructor({ store, live, runs, reviews, checks, providers, access, extras, schedules, planned, changes, lookup, repository, pulls, hosting, load, gauges, easy, fast, goEasy, holding, balancer, growth, spent, later, fixer, letters, coordination, search, install = () => {}, signIn = () => {}, terminal = false, windows = null, show = showFolder, forgetSessions = () => {}, log = () => {} }) {
    Object.assign(this, { store, live, runs, reviews, checks, providers, access, extras, schedules, planned, changes, lookup, repository, pulls, hosting, load, gauges, easy, fast, goEasy, holding, balancer, growth, spent, later, fixer, letters, coordination, search, install, signIn, terminal, windows, show, forgetSessions, log });
    this.copySession = randomBytes(32).toString("hex");
    this.shortening = new Shortening(runs);
    this.arriving = new Map();
    this.receipts = new Map();
    this.merging = new Map();
    this.oldPageMs = 12_000;
    this.listings = new Map();
    this.objections = new Objections({ store, place: (id) => runs.placeOf(id) });
    this.whole = new Whole(runs, reviews.mender, { repository, objections: this.objections });
    this.carried = new Carried(runs);
    this.opened = new Opened({ carried: this.carried, schedules, access, providers, log });
    runs.unused = (id) => this.deleteChat(id);
    this.branches = new Branches(runs, { shown: (turn) => reviews.shown(turn) });
    /** When it took back a message that had not arrived yet: it may still come. */
    this.takenBack = new Map();
    /** How long a message waits here for the end of the answer stopped before it. Longer, it waits in its page (connect-outbox.js). */
    this.closing = 3000;
    const chat = "([0-9a-f]{32})";
    const part = "([^/]{1,200})";
    this.routes = [
      ["GET", "/bookmarks", this.list],
      ["POST", "/bookmarks/search", this.find],
      ["GET", "/bookmarks/archived", this.archived],
      ["GET", `/bookmarks/${chat}/conversation`, this.conversation],
      ["PATCH", `/bookmarks/${chat}/title`, this.rename],
      ["PATCH", `/bookmarks/${chat}/pin`, this.pin],
      ["PATCH", `/bookmarks/${chat}/archive`, this.archive],
      ["POST", "/chats", this.create],
      ["POST", "/chats/warm", this.warm],
      ["POST", "/chats/carried", this.carry],
      ["DELETE", `/chats/${chat}`, this.remove],
      ["POST", "/chats/stop", this.stopChats],
      ["POST", `/chats/${chat}/seen`, this.seen],
      ["GET", "/tasks", this.tasks],
      ["POST", "/agent", this.ask],
      ["POST", `/agent/chats/${chat}/resume`, this.resume],
      ["POST", `/agent/chats/${chat}/later`, this.goOnLater],
      ["DELETE", `/agent/chats/${chat}/later`, this.notLater],
      ["POST", `/agent/chats/${chat}/questions`, this.closeQuestions],
      ["POST", "/later", this.alwaysLater],
      ["POST", "/usage", this.usage],
      ["POST", "/usage/history", this.usageHistory],
      ["GET", "/load", this.free],
      ["GET", "/holding", this.shownHolding],
      ["GET", "/doctor", this.diagnose],
      ["POST", "/doctor/repair", this.repair],
      ["POST", "/load", this.shownLoad],
      ["POST", "/recovery", this.backups],
      ["POST", "/load/free", this.freeLoad],
      ["POST", "/load/easy", this.spare],
      ["POST", "/computer", this.letUse],
      ["POST", "/fast", this.hasten],
      ["POST", "/balance", this.balance],
      ["POST", "/schedules", this.scheduled],
      ["POST", "/schedules/open", this.openRun],
      ["GET", "/planned", this.listPlanned],
      ["POST", "/planned", this.plan],
      ["PATCH", "/planned/(?<task>[0-9a-f]{32})", this.replan],
      ["POST", "/planned/(?<task>[0-9a-f]{32})/run", this.runPlanned],
      ["DELETE", "/planned/(?<task>[0-9a-f]{32})", this.unplan],
      ["POST", "/providers/(?<plan>[a-z]+)/install", this.installProgram],
      ["POST", "/providers/gemini/login", this.signInToGemini],
      ["POST", "/providers/chatgpt/login", this.chatGPTLogin],
      ["POST", "/providers/claude/check", this.checkClaude],
      ["POST", "/providers/claude/login", this.signInToClaude],
      ["GET", `/agent/chats/${chat}/live`, this.follow],
      ["POST", `/agent/chats/${chat}/requests/${part}/stop`, this.stop],
      ["POST", `/agent/chats/${chat}/requests/${part}/start`, this.startAnyway],
      ["POST", `/agent/chats/${chat}/requests/${part}/notes`, this.note],
      ["POST", `/agent/chats/${chat}/requests/${part}/notes/${part}/now`, this.hurry],
      ["DELETE", `/agent/chats/${chat}/requests/${part}/notes/${part}`, this.withdraw],
      ["POST", `/agent/chats/${chat}/branch`, this.branch],
      ["GET", `/agent/chats/${chat}/side`, this.shownSide],
      ["POST", `/agent/chats/${chat}/side`, this.openSide],
      ["POST", `/agent/chats/${chat}/shorten`, this.shorten],
      ["POST", `/agent/chats/${chat}/turns/([0-9a-f]{32})/pick`, this.pick],
      ["POST", `/agent/chats/${chat}/turns/([0-9a-f]{32})/review`, this.review],
      ["PATCH", `/agent/chats/${chat}/turns/([0-9a-f]{32})/review`, this.checked],
      ["POST", `/agent/chats/${chat}/turns/([0-9a-f]{32})/undo`, this.undo],
      ["GET", `/agent/chats/${chat}/changes`, this.lacking],
      ["POST", `/agent/chats/${chat}/changes/look`, this.change],
      ["POST", `/agent/chats/${chat}/copy/take`, this.take],
      ["POST", `/agent/chats/${chat}/copy/back`, this.untake],
      ["POST", `/agent/chats/${chat}/copy/merge`, this.merge],
      ["POST", `/agent/chats/${chat}/copy/drop`, this.rejoin],
      ["POST", `/agent/chats/${chat}/copy/replace`, this.replaceCopy],
      ["GET", `/agent/chats/${chat}/folder`, this.folder],
      ["POST", `/agent/chats/${chat}/folder/open`, this.openFolder],
      ["POST", `/agent/chats/${chat}/git`, this.standing],
      ["POST", `/agent/chats/${chat}/git/lines`, this.standingLines],
      ["POST", `/agent/chats/${chat}/git/pull`, this.pull],
      ["POST", `/agent/chats/${chat}/git/job`, this.job],
      ["POST", `/agent/chats/${chat}/git/review`, this.reviewWhole],
      ["POST", `/agent/chats/${chat}/git/checks`, this.fixChecks],
      ["POST", `/agent/chats/${chat}/find`, this.findFiles],
      ["POST", `/agent/chats/${chat}/file`, this.namedFile],
      ["GET", `/agent/chats/${chat}/projects`, this.shownProjects],
      ["POST", `/agent/chats/${chat}/browser/open`, this.openBrowser],
      ["POST", `/agent/chats/${chat}/simulator/open`, this.openSimulator],
      ["POST", `/agent/chats/${chat}/projects/([0-9a-f]{16})/open`, this.openProject],
      ["POST", `/agent/chats/${chat}/projects/([0-9a-f]{16})/close`, this.closeProject],
      ["POST", `/agent/chats/${chat}/projects/([0-9a-f]{16})/again`, this.projectAgain],
      ["POST", `/agent/chats/${chat}/projects/([0-9a-f]{16})/stop`, this.stopProject],
      ["POST", "/access/folders/(?<folder>[0-9a-f]{12})/find", this.findFilesIn],
      ["POST", "/access/folders/(?<folder>[0-9a-f]{12})/icon", this.icon],
      ["POST", "/access/folders/(?<folder>[0-9a-f]{12})/original", this.original],
      ["POST", "/access/folders/(?<folder>[0-9a-f]{12})/setups", this.setupCommands],
      ["POST", "/access/folders/(?<folder>[0-9a-f]{12})/branches", this.branchesIn],
      ["GET", `/files/${chat}`, this.files],
      ["PUT", `/files/${chat}/([0-9a-f]{32})`, this.upload],
      ["GET", `/files/${chat}/([0-9a-f]{32})`, this.download],
      ["GET", "/access", this.shownAccess],
      ["POST", "/access/auto", this.folderAuto],
      ["POST", "/access/ask", this.askAccess],
      ["POST", "/access/devices", this.askDevice],
      ["DELETE", "/access/devices/(?<key>[0-9a-f]{32})", this.removeDevice],
      ["DELETE", "/access/folders/(?<folder>[0-9a-f]{12})", this.removeFolder],
      ["DELETE", "/access/tools/(?<tool>[0-9a-f]{12})", this.removeTool],
      ["POST", "/access/tools/(?<tool>[0-9a-f]{12})/login", this.logInTool],
      ["PATCH", `/chats/${chat}/access`, this.lower],
      ["PATCH", `/chats/${chat}/auto`, this.auto],
      ["POST", `/agent/chats/${chat}/requests/${part}/hold`, this.decide],
      ["GET", `/chats/${chat}/turns/([0-9a-f]{32})/changes/(\\d{1,3})`, this.changedLines],
    ].map(([method, path, handler]) => ({ method, path: new RegExp(`^${path}$`), pattern: path, handler }));
    /** A helper's chat is read and stopped like any other, and the person can write to it while it works. The rest is up to the chat it belongs to. */
    this.closed = new Set([this.rename, this.pin, this.archive, this.remove, this.upload, this.lower, this.auto, this.branch, this.shownSide, this.openSide, this.shorten, this.replaceCopy]);
    /** What is left to do with a chat whose own file is damaged. */
    this.kept = new Set([this.conversation, this.remove, this.files, this.download]);
    /** These begin work under the accounts the page showed. A message compares them itself (`admitted`). */
    this.bound = new Set([this.warm, this.note, this.goOnLater, this.pick, this.review, this.reviewWhole, this.shorten, this.plan, this.replan, this.runPlanned]);
    /** A chat on the side (beside.mjs) can do this and nothing else. */
    this.aside = new Set([this.conversation, this.ask, this.follow, this.stop, this.remove, this.seen, this.branch]);
  }

  /** The route for a request, or null. `bytes` is how much of a body it takes. */
  match(method, address) {
    const path = `/${String(address).replace(/^\//, "")}`;
    for (const route of this.routes) {
      const found = route.method === method && route.path.exec(path);
      if (found) return { ...route, action: `${method} ${path}`, named: found.groups, params: found.slice(1), bytes: method === "PUT" ? MAX_FILE : method === "GET" ? 0 : JSON_LIMIT };
    }
    return null;
  }

  /** null, or the refusal where the accounts are no longer those the page showed at the click. */
  otherAccount({ sign_in, model_id }) {
    // The pages of a server of before name none. One that is named still has to be the one that is here.
    if (this.runs.rests && sign_in === undefined) return null;
    const code = this.providers.unlike(sign_in, planModel(model_id).provider);
    return code ? refuse(409, code, "Check the account before sending again.", { recoverable: false }) : null;
  }

  async handle({ route, query = {}, body = Buffer.alloc(0) }) {
    const [chat, ...rest] = route.named ? [] : route.params;
    const request = { action: route.action, ...route.named, query: new URLSearchParams(query && typeof query === "object" ? query : {}), body };
    if (["POST", "PATCH"].includes(route.method)) {
      try {
        request.json = body.length ? JSON.parse(body.toString("utf8")) : {};
      } catch { /* refused below */ }
      if (!request.json || typeof request.json !== "object" || Array.isArray(request.json)) return refuse(422, "invalid_request");
    }
    try {
      if (this.bound.has(route.handler)) await this.providers.recheck();
      if (chat && this.store.damaged.has(chat)) {
        // Read again: a file that was put back is a chat like any other.
        this.store.load();
        if (this.store.damaged.has(chat)) return this.kept.has(route.handler) ? await route.handler.call(this, request, chat, ...rest) : broken();
      }
      if (chat && !this.store.get(chat)) return missing();
      if (chat && this.closed.has(route.handler) && this.store.get(chat).parent) return belongs();
      if (chat && this.store.get(chat).side_of && !this.aside.has(route.handler)) return belongs();
      const other = this.bound.has(route.handler) && route.handler !== this.replan && this.otherAccount(request.json);
      if (other) return other;
      if (chat) this.runs.taken(chat);
      return await route.handler.call(this, request, ...(chat ? [chat, ...rest] : []));
    } catch (error) {
      if (error instanceof Refusal) return refuse(error.status, error.code, error.words, { recoverable: false, ...error.extra });
      if (error.code === "invalid_cursor") return refuse(400, "invalid_cursor");
      this.log("request_failed", { route: route.pattern, error: error.code || error.name });
      // The chat the request names, or the one a question on the side belongs to.
      const named = [request.json?.chat_id, request.json?.chat];
      if ([...named, ...[chat, ...named].map((id) => this.store.chats.get(id)?.side_of)].some((id) => this.store.damaged.has(id))) return broken();
      return refuse(500, noSpace(error) ? "disk_full" : "program_error");
    }
  }

  list({ query }) {
    const { page: rows, pinned, ...more } = this.store.list(page(query, 35, 100));
    return success({ bookmarks: rows.map(bookmarkMeta), ...more, pinned: pinned.map(bookmarkMeta) });
  }

  /**
   * Only one place of each chat, as consens' own search answers it, and beside
   * them the chats themselves: the page may not have loaded one that old.
   */
  async find({ json: body }) {
    if (typeof body.query !== "string" || !(body.cursor === undefined || (typeof body.cursor === "string" && body.cursor.length <= 512))) return refuse(422, "invalid_request");
    const found = await this.search.find(body.query, body.cursor);
    const chats = found.results.map((hit) => this.store.get(hit.chat_id)).filter(Boolean);
    return success({ ...found, bookmarks: chats.map((chat) => ({ ...bookmarkMeta(chat), query: String(chat.query || "").slice(0, 120) })) });
  }

  archived({ query }) {
    const { page: rows, has_more: more, next_cursor: next } = this.store.list({ ...page(query, 100, 100), archived: true });
    return success({ bookmarks: rows.map(bookmarkMeta), has_more: more, next_cursor: next });
  }

  /** Out of the list, and back with the next message or answer (runs.mjs). */
  archive({ json: body }, id) {
    if (typeof body.archived !== "boolean") return refuse(422, "invalid_request");
    const chat = this.store.get(id);
    if (Boolean(chat.archived_at) !== body.archived) {
      this.store.save({ ...chat, archived_at: body.archived ? new Date().toISOString() : null });
      this.runs.tasks.listed(id);
    }
    if (body.archived) {
      this.later.withdraw(id);
      this.fixer.drop(id);
      this.letters.drop(id);
    }
    return success({ bookmark: bookmarkMeta(this.store.get(id)) });
  }

  conversation({ query }, id) {
    const newest = query.get("order") === "newest";
    let { turns, ...more } = this.store.conversation(id, { ...page(query, 50, 100), newest });
    // Nobody closed what was running when the chat's file was lost, and nothing runs there now.
    if (this.store.damaged.has(id)) turns = turns.map((turn) => (turn.status === "pending" ? { ...turn, status: "failed", agent_failure: { code: "interrupted", error: FAILURES.interrupted } } : turn));
    const through = this.store.known(id)?.replacedThrough;
    if (through) turns = turns.map(turn => turn.position <= through && turn.agent_failure?.resumable
      ? { ...turn, agent_failure: { ...turn.agent_failure, resumable: false } } : turn);
    const running = turns.findLast((turn) => turn.status === "pending");
    const served = new Set(this.store.known(id)?.coordinates ? this.runs.coordination.begunBy(id).flatMap(({ serves = [] }) => serves) : []);
    // Under the answer that gave the first of them (coordinate.mjs). The list of the page may not reach as far back.
    const given = (turn) => (served.has(turn.id) ? { tasks: this.runs.coordination.tasksOf(id, turn.id) } : {});
    return success({
      chat_id: id, turns: turns.filter((turn) => turn.status !== "pending").map((turn) => ({ ...publicTurn(this.reviews.shown(turn)), ...given(turn) })), ...more, ...(newest ? { order: "newest" } : {}),
      running: running ? {
        id: running.id, question: running.question, client_request_id: running.client_request_id, position: running.position, created_at: running.created_at,
        attachments: publicTurn(running).attachments || [],
        agent_settings: { selection: running.agent_settings.selection, file_ids: running.agent_settings.file_ids, project: running.agent_settings.project, ...(running.agent_settings.several ? { several: running.agent_settings.several } : {}), ...(running.agent_settings.dictated ? { dictated: true } : {}),
          // Who opens the chat meanwhile reads that nobody typed this message.
          ...(running.agent_settings.planned ? { planned: running.agent_settings.planned } : {}), ...(running.agent_settings.fixing ? { fixing: running.agent_settings.fixing } : {}), ...(running.agent_settings.from_chats ? { from_chats: running.agent_settings.from_chats } : {}) },
        ...(running.asked_by ? { asked_by: running.asked_by } : {}),
        ...(running.asked_note_id ? { asked_note_id: running.asked_note_id } : {}),
        hold: this.runs.running.get(id)?.holds?.hold || null,
      } : null,
      ...(this.shortening.at(id) ? { shortening: this.shortening.at(id) } : {}),
    });
  }

  rename({ json: body }, id) {
    const title = deriveTitle(typeof body.title === "string" ? body.title : "");
    if (!title) return refuse(400, "invalid_request", "A chat needs a name.");
    this.store.save({ ...this.store.get(id), title, title_source: "user" });
    this.runs.tasks.listed(id);
    return success({ bookmark: bookmarkMeta(this.store.get(id)) });
  }

  pin({ json: body }, id) {
    if (typeof body.pinned !== "boolean") return refuse(422, "invalid_request");
    this.store.save({ ...this.store.get(id), pinned_at: body.pinned ? new Date().toISOString() : null });
    this.runs.tasks.listed(id);
    return success({ bookmark: bookmarkMeta(this.store.get(id)) });
  }

  create({ json: body }) {
    const chat = this.store.create({ title: typeof body.title === "string" ? body.title : "", temporary: body.temporary === true });
    return json(201, { status: "success", chat: chatMeta(chat) });
  }

  /**
   * The person is writing a message for a chat, or for one that does not exist
   * yet and gets its id here. Its provider program opens meanwhile (runs.mjs
   * `warmUp`). That takes the right the message itself will take: the program
   * runs in the person's folder and starts their servers. Of a new chat only its
   * place is written down, and its message says that once more. Full auto is a
   * right that lasts, so only the message gives it.
   */
  warm(asked) {
    const { json: body } = asked;
    const model = this.asked(body);
    if (!model || !(body.chat_id === undefined || ID.test(body.chat_id))) return refuse(422, "invalid_request");
    const { runs } = this;
    let chat = body.chat_id ? this.store.get(body.chat_id) : null;
    if (chat && (chat.parent || chat.side_of)) return belongs();
    if (!chat && body.chat_id) return missing();
    const refusal = runs.shut ? "device_offline" : this.providers.refusal(model.provider, model.model);
    if (refusal) return refuse(409, refusal, "", { recoverable: false });
    const begins = !chat || (chat.turn_count === 0 && runs.spares.has(chat.id));
    const place = this.access.place(chat || {}, body.project);
    const before = publicProject(chat);
    // Another level or folder is for the message to say.
    if (!begins && (place.id !== before.id || place.access !== before.access)) return success({ chat_id: chat.id });
    const auto = !runs.rests && place.access !== "own" && begins && body.project?.consent === 2 && body.project?.auto === true;
    const { device, signed } = this.access.enter(asked, { access: place.access, folder: place.id, always: auto || keyed(chat) });
    if (begins) {
      chat ||= this.store.create({});
      runs.spare(chat.id, true);
      if (place.id !== before.id || place.access !== before.access) {
        runs.closeWarm(chat.id);
        const { path: _path, ...project } = place;
        this.store.save({ ...chat, project });
      }
    }
    if (body.coordinates || chat.coordinates || chat.started_by || chat.isolated) return success({ chat_id: chat.id });
    runs.warmUp(chat.id, { ...model, place, device, auto, signed, check: this.checks.read(body.check, model.provider), suggests: body.suggest_next === true, raises: body.raises === true, timezone: typeof body.timezone === "string" ? body.timezone : "" })
      .catch((error) => this.log("warm_failed", { chat: chat.id, error: error.code || error.name }));
    return success({ chat_id: chat.id });
  }

  /**
   * The conversation goes on here (carried.mjs). It begins no work. Signed, the
   * chat may do what a new one may; without, it stays with its own folder.
   */
  carry(request) {
    const given = readCarried(request.json);
    if (!given) return refuse(422, "invalid_request");
    const known = given.chat ? this.store.get(given.chat) : null;
    if (given.chat && !known) return missing();
    if (known?.parent) return belongs();
    const { signed } = this.access.enter(request, { always: Boolean(known) && keyed(known) });
    try {
      const chat = known ? this.carried.goOn(known.id, given, signed) : this.carried.begin(given, signed);
      return json(201, { status: "success", chat_id: chat.id, temporary: chat.temporary === true, bookmark_meta: chat.temporary ? null : bookmarkMeta(chat) });
    } catch (error) {
      if (error.code === "chat_moved_on") return refuse(409, "chat_moved_on", "This chat has gone on meanwhile.", { recoverable: false });
      throw error;
    }
  }

  tasks() {
    return { status: 200, type: "text/event-stream", stream: this.runs.tasks.follow() };
  }

  /** Some page shows the answer: it is no news any more, on any of them. A page that still shows an older one says nothing about it. */
  seen({ json: body }, id) {
    const chat = this.store.get(id);
    if (chat.unseen && body.turn === newsOf(chat)) {
      this.store.save({ ...chat, unseen: null });
      this.runs.tasks.changed(id);
    }
    return success({});
  }

  async remove(_request, id) {
    return success({ folder_kept: await this.deleteChat(id) });
  }

  /** Resolves to whether the chat's folder stayed because the user's files are in it. */
  async deleteChat(id) {
    this.runs.going.add(id);
    try {
      return await this.dropChat(id);
    } finally {
      this.runs.going.delete(id);
    }
  }

  /** Goes on with the chats this program was deleting when it ended. */
  async finishDeleting() {
    for (const id of this.runs.projects.cut) await this.deleteChat(id).catch((error) => this.log("clean_failed", { error: error.code || error.name }));
  }

  async dropChat(id) {
    this.runs.projects.parting(id);
    this.later.drop(id);
    this.fixer.drop(id);
    this.letters.drop(id, { sent: true });
    await this.runs.release(id);
    if (this.store.damaged.has(id)) {
      // What may go of its folder stood in its file, so all of it stays.
      const { folder } = this.store.damaged.get(id);
      for (const child of [...this.store.children(id), ...this.store.sides(id)]) await this.deleteChat(child.id);
      this.store.delete(id);
      try {
        return Boolean(folder) && fs.readdirSync(folder).length > 0;
      } catch {
        return false;
      }
    }
    await this.runs.projects.settled(id);
    await this.runs.undo.settled(id);
    // It works in the folder that goes now.
    await this.hosting.running.forget(id);
    await this.runs.looks?.forget(id);
    await this.runs.simulator?.all.forget(id);
    let kept = false;
    for (const child of [...this.store.children(id), ...this.store.sides(id)]) kept = await this.deleteChat(child.id) || kept;
    const open = await this.runs.projects.leave(id);
    const chat = this.store.get(id) || {};
    const { folder, copy, parent, temporary, side_of: side } = chat;
    // A helper works in the folder of its chat, one of several answers has its own.
    const shared = parent && this.store.get(parent.chat)?.folder === folder;
    const at = this.runs.made(folder) ? this.store.get(id).folder_at : "";
    // While the chat is still there: cut off in between, it is deleted once more and nothing is left behind.
    this.forgetSessions(shared ? "" : folder, sessionsOf(chat));
    this.store.delete(id);
    this.planned.forget(id);
    if (shared || side) return kept;
    if (!parent && !temporary) this.runs.tasks.changed(id);
    return copy ? open || kept : !removeEmptyWorkspace(this.runs.files, folder, at) || open || kept;
  }

  /** Somebody opened the overview. What the plans say arrives as an ordinary state of the providers. */
  usage() {
    this.providers.askUsage();
    return success({});
  }

  /** Reading and withdrawing need no signature. Only an approved browser
   * can expand access, and only from the selection it actually saw. */
  usageHistory(asked) {
    const { timezone, plan, on, revision } = asked.json;
    if (plan !== undefined || on !== undefined) {
      if (!PROVIDERS.includes(plan) || typeof on !== "boolean") return refuse(422, "invalid_request");
      if (on) {
        this.access.admit(asked, { always: true });
        if (!this.providers.allowed.includes(plan)) return refuse(403, "not_eligible");
      }
      if (!this.spent.choose(plan, on, revision)) return refuse(409, "history_changed");
    }
    return success(this.spent.look({ timezone: typeof timezone === "string" ? timezone.slice(0, 64) : "" }));
  }

  /**
   * Whether these files are the ones the person attached. `attached` says it
   * under the signature of the message: `{id: {name, sum}}` for what that
   * browser sent. A file it does not name has to be known in this chat
   * already. Pages that do not know the field yet leave it out, and nobody on
   * the way can: the signature covers the whole body.
   */
  asSent(id, files, attached) {
    if (attached === undefined) return true;
    if (!attached || typeof attached !== "object") return false;
    return files.every((file) => {
      if (!Object.hasOwn(attached, file.id)) return file.kind !== "upload" || this.store.sent(id, file.id, (one) => !left(this.store.get(id), one));
      const { name, sum } = attached[file.id] || {};
      return typeof name === "string" && fileName(name) === file.name && sum === sumOf(this.store.bytes(id, file.id));
    });
  }

  /** `body` is what is asked for, `asked` the request the person signed for it (`resume`). `right` in its place: an order from before, with what its click was allowed and agreed to, and `still`, whether it stands (later.mjs). */
  async ask(asked, body = asked.json, right = null) {
    if (right) return this.admitted(asked, body, right);
    // While the message is looked at, which can take seconds, nothing begins in this chat by itself.
    const came = Symbol("came");
    this.arriving.set(came, body.chat_id);
    try {
      return await this.admitted(asked, body, null);
    } finally {
      this.arriving.delete(came);
    }
  }

  async admitted(asked, body, right) {
    const id = ID.test(body.chat_id) ? body.chat_id : "";
    let chat = this.store.get(id);
    if (!chat) return missing();
    if (chat.parent) return belongs();
    const request = body.client_request_id;
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!REQUEST.test(request || "") || !question || question.length > QUESTION_CHARS) return refuse(422, "invalid_request");

    const earlier = this.store.findTurn(id, turnId(id, request));
    if (earlier) return this.repeat(chat, earlier, question, body);
    if (body.recover_only === true) {
      return refuse(404, "answer_unavailable", "No saved answer is available for this request.", { recoverable: false });
    }

    if (!right) {
      await this.providers.recheck();
      if (!this.store.get(id)) return missing();
      const other = this.otherAccount(body);
      if (other) return other;
      chat = this.store.get(id);
    }
    // One model, or the same question to several of them (several.mjs).
    const open = !right && this.balancer.takes(body);
    let models = open ? [] : (Array.isArray(body.models) ? body.models : [body]).map((one) => this.asked(one || {}));
    if ((!models.length && !open) || models.length > MOST_ANSWERS || models.includes(null) || new Set(models.map(({ modelId }) => modelId)).size !== models.length) return refuse(422, "model_unavailable");
    const ids = Array.isArray(body.file_ids) ? body.file_ids : [];
    const files = ids.map((file) => this.store.file(id, file));
    if (ids.length > FILES || new Set(ids).size !== ids.length || files.includes(null)) return refuse(422, "invalid_request", "Invalid file IDs");
    if (!this.asSent(id, files, body.attached)) return refuse(409, "file_changed", "An attachment is not the one that was sent.", { recoverable: false });
    const guide = said(body);
    if (!guide.ok) return refuse(422, "invalid_request", "Project instructions are too long");
    const answers = right || body.resume === true ? null : readAnswers(body.answers);
    if (answers === false) return refuse(422, "invalid_request");
    const signedIn = this.providers.now();
    if (!right && !chat.side_of) this.later.overtaken(id);
    // A stopped answer holds its chat until its provider has ended it. The next message waits for that here.
    const stopped = this.runs.of(id).filter((run) => run.stopping && run.request !== request);
    if (stopped.length) {
      let timer;
      await Promise.race([Promise.all(stopped.map((run) => run.finished)), new Promise((resolve) => { timer = setTimeout(resolve, this.closing); })]);
      clearTimeout(timer);
      if (!this.store.get(id)) return missing();
    }
    // Which plan it goes to is still open. That can take a small question to one of them, and before the words leave for it the message has to be allowed.
    let entered = null, picked = null;
    if (open) {
      const same = this.store.findTurn(id, turnId(id, request));
      if (same) return this.repeat(chat, same, question, body);
      const busy = this.runs.refusal(id, request);
      if (busy) return refuse(409, busy, "", { recoverable: false });
      if (body.resume === true && !this.goesOn(id, body.turn)) return stale();
      if (chat.side_of && !this.runs.beside.ready(this.store.get(id))) return refuse(422, "invalid_request");
      const { access, id: folder } = chat.side_of ? OWN : this.access.place(this.store.get(id), body.project);
      entered = this.access.enter(asked, { access, folder, always: this.wantsAuto(id, body) || keyed(this.store.get(id)) });
      picked = await this.balancer.message(id, body);
      if (picked.refusal) return refuse(409, picked.refusal, picked.refusal === "account_changed" ? "This chat belongs to an account that balancing does not cover. Choose a model yourself to go on." : "", { recoverable: false });
      models = [this.asked(picked)];
      if (!models[0]) return refuse(422, "model_unavailable");
      if (!this.store.get(id)) return missing();
    }
    // Signed in a moment ago, perhaps in a terminal: nobody has looked since.
    for (const { provider, model } of models) {
      if (this.providers.refusal(provider, model) !== "signed_out") continue;
      await this.providers.seen(provider);
      if (!this.store.get(id)) return missing();
      // The same question may have come once more meanwhile. From here on nothing waits until it has its turn.
      const meanwhile = this.store.findTurn(id, turnId(id, request));
      if (meanwhile) return this.repeat(this.store.get(id), meanwhile, question, body);
    }
    await this.runs.several.settled(id);
    if (!this.store.get(id)) return missing();
    if (!right && !chat.side_of && chat.twin?.tree && this.runs.projects.absent(id)) {
      // What the person signed is used up by looking at it once.
      if (!entered) {
        const { access, id: folder } = this.access.place(this.store.get(id), body.project);
        entered = this.access.enter(asked, { access, folder, always: this.wantsAuto(id, body) || keyed(this.store.get(id)) });
      }
      await this.regrown(entered.device, id);
      if (!this.store.get(id)) return missing();
      chat = this.store.get(id);
    }
    // The same question may have come a second time and begun while this one asked.
    const meanwhile = this.store.findTurn(id, turnId(id, request));
    if (meanwhile) return this.repeat(chat, meanwhile, question, body);
    const other = !right && this.otherAccount(body);
    if (other) return other;
    const refusal = this.runs.refusal(id, request) || (right && [...this.arriving.values()].includes(id) && "busy") || models.map(({ provider, model }) => this.providers.refusal(provider, model)).find(Boolean);
    if (refusal) return refuse(409, refusal, "", { recoverable: false });
    // Another page let it go on already, perhaps while this one asked: never twice.
    if (body.resume === true && !this.goesOn(id, body.turn)) return stale();
    const side = Boolean(chat.side_of);
    if (side && (models.length > 1 || files.length || body.resume === true || !this.runs.beside.ready(this.store.get(id)))) return refuse(422, "invalid_request");
    // Nothing waits between here and the start, so what is checked is what begins.
    const current = this.store.get(id);
    if (chat.twin && chat.twin.id !== current.twin?.id) return refuse(409, "cancelled", "", { recoverable: false });
    const place = side ? { ...OWN, path: "" } : this.access.place(current, body.project);
    // A queued message can outlive the access level its browser last saw.
    // With a server of before it just goes without (runs.mjs `rest`).
    if (!right && !this.runs.rests && (body.project?.auto === true || body.project?.follow_auto === true) && body.project.consent !== 2) {
      return refuse(409, "access_changed", "", { project: publicProject(current), recoverable: false });
    }
    if (!right && body.project?.auto === false && body.project.follow_auto === true) return refuse(409, "access_changed", "", { project: publicProject(current), recoverable: false });
    if (!side && body.project?.auto === false && this.runs.auto(id)) {
      return refuse(409, "access_changed", "", { project: publicProject(current), recoverable: false });
    }
    // Only the computer sees competing writers from every phone and tab at
    // admission. An existing or explicitly requested copy keeps its contract.
    const automatic = body.auto_workspace === true && !right && !side && place.path && !current.twin && !current.apart
      && !current.temporary && !current.isolated && !current.started_by && !current.coordinates && !body.coordinates && !body.own_copy && !body.resume && models.length === 1
      && this.runs.atWork(place.path) && this.runs.projects.copies.roomy();
    const copyOnly = place.path && (current.isolated || (current.started_by && !this.runs.projects.direct(current)));
    const apart = automatic ? "automatic" : (body.own_copy === true || Boolean(copyOnly)) && !current.twin;
    // A branch and an automatic copy keep their destination if copying
    // was interrupted, and so does one that was cleared away and goes on.
    // Only a manual copy needs another explicit request.
    const branch = current.resume || (current.moved?.branch && current.moved.after === current.turn_count);
    if (current.apart && current.apart !== "automatic" && !current.twin && !apart && !branch && place.path) return refuse(409, "copy_incomplete", "", { recoverable: false });
    if (apart && !place.path) return refuse(422, "invalid_request");
    // Which branch its worktree begins with. None is the main one of the server, or the one the project is on.
    // A message that waited for the first answer still names it, and by then the worktree is there.
    const base = current.twin ? "" : body.base ?? "";
    if (typeof base !== "string" || base.length > 200 || (base && !apart)) return refuse(422, "invalid_request");
    // The one that coordinates a project is that from its first message on, and works beside the folder (coordinate.mjs).
    const coordinates = body.coordinates === true && !right && !side && !this.store.get(id).turn_count;
    if (coordinates && (!leads(place) || apart || models.length > 1 || current.temporary)) return refuse(422, "invalid_request");
    if (current.coordinates && (apart || models.length > 1)) return refuse(422, "invalid_request");
    const taskCopy = current.started_by && right?.letters?.[0]?.kind === "task" && this.runs.projects.copies.roomy();
    const crowded = apart && !automatic && !taskCopy && this.runs.projects.full;
    if (crowded) return refuse(409, crowded, "", { recoverable: false });
    const auto = !right && !side && this.wantsAuto(id, body);
    const follow = auto && body.project.follow_auto === true;
    if (auto) this.allSigned(id);
    // Taken back while this one asked.
    if (right && !right.still()) return refuse(409, "cancelled", "", { recoverable: false });
    // Another page answered them, or the model took them back: an answer never goes out twice.
    if (answers && !answerable(current, answers, current.turn_count ? this.store.shown(() => this.store.turn(id, current.turn_count)) : null)) return refuse(409, "questions_changed", "", { recoverable: false });
    if (entered && !this.stillAllowed(entered, place, auto || keyed(this.store.get(id)))) return refuse(409, "access_changed", "", { project: publicProject(current), recoverable: false });
    const { device, signed, key = device } = right || entered || this.access.enter(asked, { access: place.access, folder: place.id, always: auto || keyed(this.store.get(id)) });
    if (!right && signed && body.attached) this.carried.vouch(id, body.attached);

    const live = this.runs.start(id, {
      request, question, dictated: body.dictated === true, files, ...models[0], ...(models.length > 1 ? { several: models } : { named: side ? [] : namedModels(body.consens_models), images: !side && body.consens_images === true, memory: !side && body.consens_memory === true, consensChats: !side && body.consens_chats === true, cloud: !side && ["named", true].includes(body.consens_cloud) && body.consens_cloud, schedules: !side && body.schedules === true, raises: !side && body.raises === true, suggests: body.suggest_next === true }), place, device, signed, signedIn, later: right?.fixing || (right?.letters && right.letters[0].kind !== "task") ? null : { check: body.check, signed, round: right?.round || 0, device: key, order: right?.order }, fixing: right?.fixing, letters: right?.letters, tamed: right?.tamed, coordinates, agreed: right?.agreed, answers, balance: right?.balance || picked?.balance, pledged: picked?.who,
      apart, base, auto: auto ? key : "", follow, autoOff: !right && !side && body.project?.auto === false, guide: side ? undefined : guide.guide, page: side || right ? null : pageOf(body), timezone: typeof body.timezone === "string" ? body.timezone : "", resume: body.resume === true && models.length === 1, check: side ? null : this.checks.read(body.check, models[0].provider),
    });
    return { status: 200, type: "text/event-stream", stream: live.follow() };
  }

  /** A page that was open for long says what was so back then. In a chat that has begun it switches nothing on, only keeps it over another folder or level. */
  wantsAuto(id, body) {
    const { turn_count: begun, fresh, autoOff, allowed } = this.store.get(id);
    if (this.runs.rests || autoOff || body.project?.consent !== 2 || body.project?.auto === false) return false;
    if (body.project?.follow_auto === true) return this.access.fullAuto;
    return body.project?.auto === true && (!begun || Boolean(fresh) || Boolean(allowed?.auto && this.runs.auto(id)));
  }

  /** A signature counts once, so what it allowed a moment ago is looked at once more without it. */
  stillAllowed({ key, signed }, { access, id }, always) {
    return (signed || (access === "own" && !always)) && this.access.still({ access, id: access === "own" ? "" : id, device: key });
  }

  /** The conversation up to an answer in a chat of its own (branch.mjs). It begins no work and may do no more than this one, so it needs no signature. */
  async branch({ json: body }, id) {
    if (body.turn_id !== undefined && !ID.test(body.turn_id)) return refuse(422, "invalid_request");
    try {
      const chat = await this.branches.make(id, body.turn_id);
      return json(201, { status: "success", chat_id: chat.id, bookmark_meta: bookmarkMeta(chat) });
    } catch (error) {
      if (error.code === "chat_not_found") return missing();
      if (error.code === "temporary_chat") return refuse(409, "temporary_chat", "A temporary chat is not kept.");
      if (error.code === "answer_unavailable") return refuse(409, "answer_unavailable", "This answer is still being written.");
      if (error.code === "folder_gone") return refuse(409, "folder_gone");
      throw error;
    }
  }

  shownSide(_request, id) {
    const shown = this.runs.beside.shown(id);
    return success({ side: shown && { chat_id: shown.side.id, replaces: shown.side.replaces, turns: shown.turns.map((turn) => publicTurn(turn)) } });
  }

  /** `fresh`: a new one in place of the one there is. */
  async openSide({ json: body }, id) {
    const { beside } = this.runs;
    let side = beside.of(id);
    let created = false;
    if (body.replaces !== undefined && (!ID.test(body.replaces) || body.fresh !== true)) return refuse(422, "invalid_request");
    if (side && body.replaces && body.replaces !== side.id) {
      if (side.replaces !== body.replaces) return refuse(409, "answer_unavailable");
    } else if (!side || body.fresh === true) {
      const before = this.store.sides(id);
      side = beside.open(id, side);
      created = true;
      for (const old of before) this.deleteChat(old.id).catch((error) => this.log("clean_failed", { error: error.code || error.name }));
    }
    return json(201, { status: "success", chat_id: side.id, created });
  }

  /** The person lets a chat that stopped at a limit go on once the plan is free again. It is said now, so it needs now what a message needs. */
  async goOnLater(asked, id) {
    const { json: body } = asked;
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!ID.test(body.turn || "") || !question || question.length > NOTE_CHARS) return refuse(422, "invalid_request");
    const right = this.permit(asked, id);
    const code = await this.later.set(id, body.turn, right, { question, timezone: typeof body.timezone === "string" ? body.timezone : "", check: body.check });
    if (code === "not_resumable") return stale();
    return code ? refuse(409, code, "", { recoverable: false }) : success({ later: { at: new Date(this.later.of(id).at).toISOString() } });
  }

  /** `turn`: only what was to go on with this answer. The page may say it days later (plan-later.js leave). `moved`: the conversation went on elsewhere from there, so nothing else answers here by itself either. */
  notLater({ query }, id) {
    const turn = query.get("turn");
    if (turn && query.get("moved")) this.fixer.left(id, turn);
    if (turn && (this.later.turnOf(id) || turn) !== turn) return success({});
    // It does not go on in any case. Only a restart would bring back what the disk still has.
    return this.later.withdraw(id) ? success({}) : refuse(500, "disk_full");
  }

  /** For every chat of this computer from now on. On, it begins work while nobody looks: where browsers are approved, one of them has to say so. */
  alwaysLater(asked) {
    const { json: { auto, lang } } = asked;
    if (typeof auto !== "boolean") return refuse(422, "invalid_request");
    if (auto) this.access.admit(asked, { always: this.access.state.devices.length > 0 });
    this.later.order(auto, lang === "de" ? "de" : "en");
    return success({ later: { auto } });
  }

  /** Asks what was put off. Resolves to "" or the code of the refusal. */
  async asLater(id, body, right) {
    const answer = await this.ask({}, body, right);
    return answer.stream ? "" : JSON.parse(answer.body).code || "provider_error";
  }

  /** The chat goes on with the rights it has, or a refusal as in access.mjs. Returns where, for whom and signed with which `key`. */
  permit(asked, id) {
    const chat = this.runs.owner(id);
    const { id: folder, access } = publicProject(chat);
    const place = this.access.place(chat, { id: folder, access });
    const { device, signed, key } = this.access.enter(asked, { access: place.access, folder: place.id, always: keyed(chat) });
    if (!signed) this.runs.unsigned(id);
    return { place, device, signed, key };
  }

  /**
   * Whether the notes of a check may go on to the AI of this chat: they are said
   * to it like a message, so they need what a message there needs. Without it
   * they stand beside the answer and nowhere else.
   */
  heeded(asked, id) {
    try {
      this.access.admit(asked, { always: true });
      return true;
    } catch (error) {
      // An approved browser whose clock is off signs once more.
      if (!(error instanceof Refusal) || error.code === "proof_expired") throw error;
    }
    if (keyed(this.runs.owner(id))) return false;
    this.runs.unsigned(id);
    return true;
  }

  // Both ways of passing on notes belong to one click. Its confirmation
  // can be accepted only once, including when the page asks for both.
  reviewOptions(asked, id) {
    const mend = asked.json.findings_to_agent === true, tell = asked.json.tell_agent === true;
    const allowed = (mend || tell) && this.heeded(asked, id);
    return { mend: allowed && mend, tell: allowed && tell };
  }

  /** Whether the cut-off answer the person clicked is still what the chat ends with. */
  goesOn(id, clicked) {
    const { turn_count: count, replacedThrough = 0 } = this.store.get(id);
    const last = this.store.turn(id, count);
    return count > replacedThrough && last?.id === clicked && resumable(last);
  }

  /** A model as the page names it, in what a run needs, or null. */
  asked({ model_id: modelId, reasoning_effort: effortId = "default" }) {
    const { provider, model } = planModel(modelId);
    if (!provider || !validModel(model) || !(effortId === "default" || validEffort(effortId))) return null;
    return { provider, model, modelId, effortId, effort: effortId === "default" ? "" : effortId, label: this.providers.label(provider, model) };
  }

  /** The person goes on with one of several answers. Those that are still being written end with it. */
  async pick(asked, id, turnId) {
    const { json: body } = asked;
    const gone = () => refuse(409, "answer_unavailable", "This answer cannot be taken any more.");
    if (!ID.test(body.answer || "")) return refuse(422, "invalid_request");
    const { several } = this.runs;
    const found = this.store.findTurn(id, turnId);
    if (!found?.agent_settings.several || !several.offers(id, found, body.answer)) return gone();
    const from = { ...this.permit(asked, id), signedIn: this.providers.now() };
    const run = this.runs.running.get(id);
    if (run) {
      this.runs.stop(id, run.request);
      await run.finished;
    }
    await this.runs.several.settled(id);
    const turn = this.store.get(id) && !this.runs.running.has(id) && this.store.findTurn(id, turnId);
    if (!turn || !several.offers(id, turn, body.answer)) return gone();
    const other = this.otherAccount(body);
    if (other) return other;
    several.pick(id, turn, body.answer);
    this.checks.picked(this.store.findTurn(id, turnId), body.answer, body.checks, from);
    return json(200, finalFrame(this.store.get(id), this.reviews.shown(this.store.findTurn(id, turnId))));
  }

  /**
   * Takes back what an answer changed in the folder, or brings it back again
   * (undo.mjs). It writes in the person's own files, so an approved browser has
   * to ask for it, on every level.
   */
  async undo(asked, id, turn) {
    const { json: { back, paths } } = asked;
    if (typeof back !== "boolean" || !named(paths)) return refuse(422, "invalid_request");
    return this.written(asked, () => this.runs.undo.step(id, turn, { back, paths }));
  }

  /**
   * What writes in a folder of the person's on their click: an approved
   * browser asks for it, on every level. `id`: the chat whose copy it is
   * about. Another window may have discarded that, and the page does not know.
   */
  async written(asked, work, id = "") {
    this.access.admit(asked, { always: true });
    try {
      return json(200, { files: await work() });
    } catch (error) {
      if (error.code === "use_git") return refuse(409, "use_git", "What was made here comes into the project with a merge or a pull request.");
      if (error.code === "undo_gone") return refuse(404, "undo_gone", "These changes cannot be taken back any more.");
      if (error.code === "folder_busy") return refuse(409, "folder_busy", "An answer is at work in this folder.", error.more);
      if (["access_denied", "folder_gone", "copy_unknown"].includes(error.code)) return refuse(409, error.code === "copy_unknown" ? "folder_gone" : error.code, "This folder cannot be used any more.",
        id ? { project: publicProject(this.store.get(id)) } : {});
      throw error;
    }
  }

  /** Brings over what the project lacks of the chat's copy, or of the one an answer was given in (projects.mjs). */
  take(asked, id) {
    const { json: { paths } } = asked;
    if (!named(paths)) return refuse(422, "invalid_request");
    const { projects, undo } = this.runs;
    return this.written(asked, () => projects.take(id, { undo, names: paths && new Set(paths) }), id);
  }

  /**
   * A page from before the receipts waits about 15 seconds and can only ask
   * again. Shortly before that it hears, in words it has, that this still goes
   * on, and the same request then gets the outcome of the first one.
   */
  async oldPage({ json: { shown, sure, copy: seenCopy, seen } }, device, id, action, work) {
    const copy = this.store.get(id)?.twin?.id;
    const key = sumOf(JSON.stringify([device, id, action, copy, shown, sure, seenCopy, seen]));
    let entry = this.merging.get(key);
    if (entry?.commit) {
      // A completed retry can confirm the exact branch update only.
      const { projects } = this.runs;
      const place = projects.reached(id) && projects.copies.trees.place(projects.copies.get(copy).project);
      return place?.commit === entry.commit && place.branch === shown.into ? entry.result : refuse(409, "merge_moved");
    }
    if (!entry) {
      entry = {};
      entry.result = work(device, entry).finally(() => {
        // Nobody waited for the end of it, so the next click learns of it.
        if (entry.commit || entry.late) setTimeout(() => this.merging.delete(key), 60_000).unref();
        else this.merging.delete(key);
      });
      entry.result.catch(() => {});
      this.merging.set(key, entry);
    }
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, this.oldPageMs); });
    try {
      const done = await Promise.race([entry.result, late]);
      if (done && !entry.commit) this.merging.delete(key);
      if (!done) entry.late = true;
      return done || (action === "merge" ? refuse(409, "merge_pending") : refuse(409, "folder_busy", "An answer is at work in this folder.", { chat: id, title: "" }));
    } finally { clearTimeout(timer); }
  }

  // A relay deadline ends the request, not the disk operation. A receipt
  // can only read this browser's result and never repeats a write.
  async copyAction(asked, id, action, work) {
    const device = this.access.admit(asked, { always: true });
    const { check, wait } = asked.json;
    if (check === undefined && wait !== true && action !== "recovery") return this.oldPage(asked, device, id, action, work);
    const key = check === undefined ? randomBytes(16).toString("hex") : check;
    let item = this.receipts.get(key);
    if (check !== undefined) {
      if (!item || item.device !== device || item.id !== id || item.action !== action) return refuse(409, "copy_unknown_result");
    } else {
      if (this.receipts.size >= 64) return refuse(409, "folder_busy");
      const result = work(device).catch(error => refuse(500, noSpace(error) ? "disk_full" : "program_error"));
      item = { device, id, action, result };
      this.receipts.set(key, item);
      result.then(() => setTimeout(() => this.receipts.delete(key), 60_000).unref());
    }
    let timer;
    try {
      const response = await Promise.race([item.result, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
      if (!response) return json(202, { status: "working", check: key });
      this.receipts.delete(key);
      return response;
    } finally { clearTimeout(timer); }
  }

  /** Merges the branch of a chat's worktree into the one the project is on (projects.mjs). The click covers what the page has shown, and nothing that came since. */
  merge(asked, id) {
    return this.copyAction(asked, id, "merge", (_device, receipt) => this.mergeNow(asked.json.shown, id, receipt));
  }

  async mergeNow(shown, id, receipt) {
    const word = (value) => typeof value === "string" && value.length > 0 && value.length <= 500;
    if (!shown || ![shown.branch, shown.into].every(word) || ![shown.commit, shown.head].every((one) => COMMIT.test(one || "")) || !Number.isSafeInteger(shown.open) || !/^[0-9a-f]{64}$/.test(shown.seen || "")) return refuse(422, "invalid_request");
    try {
      const { branch, into, files, commit } = await this.runs.projects.merge(id, shown, { undo: this.runs.undo, idle: () => !this.runs.shut && !this.runs.going.has(id) && !this.runs.of(id).length });
      this.runs.tasks.changed(id);
      if (receipt) receipt.commit = commit;
      return success({ branch: plainText(branch, 200), into: plainText(into, 200), files });
    } catch (error) {
      if (/^merge_/.test(error.code || "")) return refuse(409, error.code, "The branch was not merged.", { files: (error.files || []).map((name) => plainText(name, 500)), ...(error.linked ? { linked: true } : {}), ...(error.lock ? { lock: plainText(error.lock, 500) } : {}), ...(error.said ? { said: plainText(withoutSecrets(error.said), 400) } : {}) });
      if (error.code === "folder_busy") return refuse(409, "folder_busy", "An answer is at work in this folder.", error.more);
      if (["access_denied", "folder_gone", "copy_unknown", "use_git"].includes(error.code)) return refuse(409, "folder_gone", "This folder cannot be used any more.", { project: publicProject(this.store.get(id)) });
      if (error.code === "git") return refuse(409, "merge_unable", "The branch was not merged.", { files: [], said: plainText(withoutSecrets(error.said || ""), 400) });
      throw error;
    }
  }

  /** Takes back what was brought over last. `take` says which one that is: a click that comes twice must not reach the one before. */
  untake(asked, id) {
    const { json: { take } } = asked;
    if (!ID.test(take || "")) return refuse(422, "invalid_request");
    return this.written(asked, () => this.runs.projects.untake(id, take, { undo: this.runs.undo }), id);
  }

  /** Bind the signed confirmation to this connection and browser as well as
   * the two directories. A dialog from before a restart needs another look. */
  replacement(id, device) {
    const chat = this.store.get(id);
    if (!chat?.project || !this.access.still({ ...chat.project, device })) return null;
    const source = this.runs.projects.absent(id);
    if (!source) return null;
    const { grantsVersion, most, folders, devices } = this.access.state;
    const grant = folders.find(one => one.id === chat.project.id && !one.removed);
    const browser = devices.find(one => one.id === device);
    if (!grant || !browser) return null;
    const state = [this.copySession, this.access.device, device, browser.added_at, grantsVersion, most, grant.added_at,
      id, chat.turn_count, chat.twin, chat.project, chat.allowed, source.project, source.at, source.root];
    return { source: source.project, copy: source.id, seen: sumOf(JSON.stringify(state)) };
  }

  /**
   * Somebody deleted the folder of a worktree. Its branch is in the project's
   * repository all the same, so the next message makes it again and nobody is
   * asked. Where that cannot be done, the message is refused as for any folder
   * that is gone, and the page offers it.
   */
  async regrown(device, id) {
    const offer = device && this.replacement(id, device);
    if (offer) await this.replaced(id, device, { ...offer, sure: true }, { pause: false });
  }

  replaceCopy(asked, id) { return this.replaced(id, this.access.admit(asked, { always: true }), asked.json); }

  replaced(id, device, { sure, copy, seen }, { pause = true } = {}) {
    const { projects, undo } = this.runs;
    return projects.alone(id, async () => {
      const offer = this.replacement(id, device);
      if (!offer) return refuse(409, "folder_gone");
      const busy = (reservation) => this.runs.shut || this.runs.going.has(id) || this.runs.of(id).length || undo.at(id, reservation) || this.runs.atWork(offer.source);
      if (busy()) return refuse(409, "folder_busy");
      if (sure !== true || copy !== offer.copy || seen !== offer.seen) {
        return refuse(409, "copy_missing", "Confirm creating a new copy.", { copy: offer.copy, seen: offer.seen, project: publicProject(this.store.get(id)) });
      }
      // Cleanup can outlast the other chat. Preserve the reason for refusing.
      let occupied = false;
      const valid = (reservation) => {
        if (busy(reservation)) occupied = true;
        return !occupied && this.replacement(id, device)?.seen === seen;
      };
      const rights = this.access.state.grantsVersion;
      const code = await projects.replace(id, offer.source, {
        undo, valid,
        cancelled: () => {
          // A new answer in the project is already waiting for our reservation.
          if (this.runs.atWork(offer.source)) occupied = true;
          return occupied || this.runs.shut || this.runs.going.has(id) || this.access.state.grantsVersion !== rights;
        },
        close: async () => {
          this.runs.closeWarm(id);
          await this.hosting.running.forget(id);
          await Promise.all([...this.runs.leaving]);
        },
        pause: () => {
          if (!pause) return;
          this.planned.pauseForCopy(id);
          this.later.drop(id);
          this.fixer.spoken(id, "moved");
        },
      });
      if (code === "undo_pending") return refuse(409, "folder_busy", "A file change may not have been fully undone.", { undoPending: true });
      if (code) return refuse(409, code === "folder_gone" && occupied ? "folder_busy" : code);
      this.runs.tasks.changed(id);
      return success({ project: publicProject(this.store.get(id)) });
    });
  }

  /** The signed yes must name the copy and the state from this particular warning. */
  rejoin(asked, id) {
    return this.copyAction(asked, id, "drop", () => this.rejoinNow(asked.json, id));
  }

  async rejoinNow({ sure, copy, seen, wait }, id) {
    const { twin, apart } = this.store.get(id);
    if (!twin && !apart) return success({ project: publicProject(this.store.get(id)) });
    await this.runs.projects.settled(id);
    await this.runs.undo.settled(id);
    const run = this.runs.running.get(id);
    if (run) return refuse(409, "folder_busy", "An answer is at work in this folder.", this.runs.atWork(run.folder) || { chat: id, title: "" });
    this.runs.going.add(id);
    try {
      const lost = await this.runs.projects.rejoin(id, sure === true ? { copy, seen } : wait === true && twin ? { sizes: true } : null, async () => {
        this.runs.closeWarm(id);
        await this.hosting.running.forget(id);
        await Promise.all([...this.runs.leaving]);
      });
      if (lost?.unavailable) return refuse(409, lost.reason || "folder_gone");
      if (lost) return refuse(409, "copy_unsaved", "Confirm discarding this copy.", lost);
    } finally {
      this.runs.going.delete(id);
    }
    return success({ project: publicProject(this.store.get(id)), ...(wait && twin ? { saved: true } : {}) });
  }

  /** What a chat changed in its copy of the project and the project does not have (projects.mjs). */
  async lacking({ query }, id) {
    // While an automatic transfer waits, a full tree comparison would race
    // the transfer and could offer a second, manual write of the same files.
    const chat = this.store.get(id);
    if ((chat?.apart === "automatic" || chat?.started_by) && !this.runs.projects.planted(chat.twin?.id) && this.runs.projects.brings(chat) && this.runs.coordination?.fresh(id) && this.runs.projects.there(id)) {
      return json(200, { own: true, files: [], left: 0, delivery: chat.brought?.state === "waits" ? "waits" : "pending" });
    }
    const projects = this.runs.projects, copy = chat?.twin?.id;
    // Only a page that asks for the names first knows that they are not all of it.
    if (query?.get("preview") !== "1" || !copy || !projects.planted(copy) || !projects.there(id)) return json(200, await projects.changes(id));
    // Coalesce refreshes while the complete comparison is running. A
    // provisional result has no approval token.
    let item = this.listings.get(copy);
    if (!item) {
      item = { result: projects.changes(id) };
      this.listings.set(copy, item);
      const expire = () => { if (this.listings.get(copy) === item) this.listings.delete(copy); };
      item.result.then(() => setTimeout(expire, 30_000).unref(), expire);
    }
    let timer;
    try {
      const full = await Promise.race([item.result, new Promise(resolve => { timer = setTimeout(resolve, 850); })]);
      if (this.store.get(id)?.twin?.id !== copy || !projects.there(id)) return refuse(409, "folder_gone");
      if (full) {
        this.listings.delete(copy);
        return json(200, full);
      }
      item.quick ??= projects.copies.changes(copy, projects.permission(id), false, { preview: true }).catch(() => ({ files: [], left: 0 }));
      const preview = await Promise.race([item.quick, new Promise(resolve => {
        timer = setTimeout(() => resolve({ files: [], left: 0 }), 800);
      })]);
      if (this.store.get(id)?.twin?.id !== copy || !projects.there(id)) return refuse(409, "folder_gone");
      return json(200, { files: [], previewFiles: preview.files.map(({ seen, ...file }) => file), own: true, checking: true });
    } finally { clearTimeout(timer); }
  }

  /** The file is named in the body, for an address ends up in logs. */
  async change({ json: body }, id) {
    try {
      return json(200, await this.runs.projects.difference(id, String(body.path)));
    } catch (error) {
      if (error.code !== "change_unknown" && error.code !== "copy_unknown") throw error;
      return refuse(404, "change_unknown", "This change is no longer there.");
    }
  }

  /** The overview lets a cut-off answer go on without opening the chat: with the model it had, and with what the page says in the person's language. */
  async resume(asked, id) {
    const { json: body } = asked;
    // The same click again, because its answer got lost on the way. The chat may have gone on since.
    if (this.store.findTurn(id, turnId(id, body.client_request_id))) return success({});
    const last = this.store.turn(id, this.store.get(id).turn_count);
    if (!last || !this.goesOn(id, body.turn)) return stale();
    const { selection } = last.agent_settings;
    const { id: folder, access } = publicProject(this.store.get(id));
    // The overview knows nothing of Full Auto, and a message that names no default ends it. What held until now goes on, and nothing beyond it.
    const follows = this.runs.auto(id) && this.runs.allowed(id).follow;
    const answer = await this.ask(asked, {
      chat_id: id, sign_in: body.sign_in, client_request_id: body.client_request_id, question: body.question, timezone: body.timezone, resume: true, turn: body.turn, ...selection, project: { id: folder, access, ...(follows ? { follow_auto: true, consent: follows.consent } : {}) }, check: body.check,
    });
    return answer.stream || this.store.findTurn(id, turnId(id, body.client_request_id)) ? success({}) : answer;
  }

  /** The person closes questions an answer had left open, or takes that back. */
  async closeQuestions({ json: body }, id) {
    const ids = readAnswers(body.ids);
    if (!ids || typeof body.closed !== "boolean") return refuse(422, "invalid_request");
    return this.runs.questions.close(id, ids, body.closed) ? success({ bookmark: bookmarkMeta(this.store.get(id)) }) : refuse(409, "questions_changed");
  }

  /** A question that is here already never starts a second time. */
  repeat(chat, turn, question, body) {
    const recover = body.recover_only === true;
    // Older outboxes ask for a receipt without file_ids. Compare supplied IDs
    // against the turn itself: the uploaded files need no longer exist.
    const files = turn.agent_settings?.file_ids || [];
    const ids = recover && body.file_ids === undefined ? files : body.file_ids ?? [];
    if (turn.question !== question || !Array.isArray(ids) || ids.length !== files.length || ids.some((id, i) => id !== files[i])) {
      return refuse(409, "request_conflict", "Request identity conflicts with another turn", { recoverable: false });
    }
    if (turn.status === "completed" || (recover && turn.status === "failed")) return json(200, finalFrame(chat, this.reviews.shown(turn)));
    if (turn.status === "failed") {
      return refuse(409, "answer_unavailable", "This run ended without a saved answer. Send a new message to try again.", {
        recoverable: false, recovery_state: "unavailable",
      });
    }
    return refuse(409, "request_running", "This request is still running.", { recoverable: true, recovery_state: "running" });
  }

  unreviewable(turn) {
    if (turn.status !== "completed" || !turn.assistant_response.trim()) return refuse(409, "answer_unavailable", "Only a finished answer can be checked.");
    if (undecided(turn)) return refuse(409, "answer_unavailable", "Choose one of the answers first.");
    // Carried here from consens' own models (carried.mjs): none of the plans wrote it.
    if (turn.provider === "consens") return refuse(409, "answer_unavailable", "This answer cannot be checked here.");
    return turn.assistant_response.length > REVIEWED_CHARS ? refuse(413, "too_large") : null;
  }

  /**
   * consens' models read over an answer: the page sends them what this gives it,
   * and brings back what they found. So this is where it goes out, and nothing
   * is handed over before the same question as for a plan (gate.mjs).
   */
  checked(asked, id, turnId) {
    const { json: body } = asked;
    // A page that does not say whether somebody clicked: the answer knows whether it was to be checked by itself.
    const { request_id: request, review: given, code, automatic } = body;
    const ends = given !== undefined || code !== undefined;
    if (!REQUEST.test(request || "") || (given !== undefined && (!given || typeof given !== "object")) || ![undefined, "interrupted", "not_started"].includes(code)) return refuse(422, "invalid_request");
    const found = this.store.findTurn(id, turnId);
    if (!found) return refuse(404, "answer_unavailable", "Answer not found");
    const turn = this.reviews.shown(found);
    const ours = turn.agent_review?.request_id === request && turn.agent_review.source === "consens";
    if (ours && !(given && this.reviews.open(turn)) && turn.agent_review.status !== "running") return reviewed(turn);
    if (ends) {
      // Its own Stop may not have come through, or only after this.
      if (ours && body.stopped === true) this.reviews.halted(id, request);
      const heeded = !given || !ours || !(turn.agent_review.audit.feedback || turn.agent_review.for_agent) || this.heeded(asked, id);
      const ended = ours && this.reviews.finish(turn, given, code, heeded);
      return ended ? reviewed(ended) : refuse(409, "answer_unavailable", "This check does not belong to the answer.");
    }
    if (!ours && this.reviews.stands(turn, request)) return reviewed(turn);
    const closed = this.unreviewable(turn);
    if (closed) return closed;
    const under = (ours && this.reviews.sent(turn, request)) || this.checks.atConsens(turn, typeof automatic === "boolean" ? automatic : turn.agent_settings.check === "consens");
    if (under.stopped || this.runs.gate.refused(under)) return refuse(409, this.runs.shut ? "device_offline" : "cancelled");
    const begun = ours ? turn : this.reviews.begin(turn, request, { ...this.reviewOptions(asked, id), ...under });
    return reviewed(begun, { request: reviewMaterial(turn, this.reviews.before(turn)) });
  }

  /** A plan reads over an answer. A review that runs or is there already is shown and never paid for again. */
  async review(asked, id, turnId) {
    const { json: body } = asked;
    const signedIn = this.providers.now();
    const request = body.client_request_id;
    const { provider, model } = planModel(body.model_id);
    const effortId = body.reasoning_effort || "default";
    if (!REQUEST.test(request || "")) return refuse(422, "invalid_request");
    if (!provider || !validModel(model) || !(effortId === "default" || validEffort(effortId))) return refuse(422, "model_unavailable");
    if (this.providers.refusal(provider, model) === "signed_out") await this.providers.seen(provider);
    const found = this.store.get(id) && this.store.findTurn(id, turnId);
    if (!found) return refuse(404, "answer_unavailable", "Answer not found");
    const turn = this.reviews.shown(found);
    if (this.reviews.stands(turn, request)) return reviewed(turn);
    const closed = this.unreviewable(turn);
    if (closed) return closed;
    const other = this.otherAccount(body);
    if (other) return other;
    const refusal = this.reviews.refusal(turn, request) || this.providers.unready(turn.provider) || this.providers.refusal(provider, model);
    if (refusal) return refuse(409, refusal);
    const live = this.reviews.start(turn, {
      // Whoever is signed in now is who the person asks, also where somebody else wrote the answer.
      ...this.reviewOptions(asked, id), whose: this.runs.gate.chosen(provider, signedIn), ground: this.runs.groundOf(id),
      own: ownWords(body.reviewer_instructions), request, provider, model, label: this.providers.label(provider, model), effort: effortId === "default" ? "" : effortId,
    });
    return { status: 200, type: "text/event-stream", stream: live.follow() };
  }

  /** Whoever clicks while it is at work already sees that one through. It uses the plan and is what the next answer reads, so it needs what a message in this chat needs. */
  async shorten(asked, id) {
    const { json: body } = asked;
    const request = body.client_request_id;
    if (!REQUEST.test(request || "")) return refuse(422, "invalid_request");
    const running = this.shortening.at(id);
    if (running) return { status: 200, type: "text/event-stream", stream: this.live.get(id, running).follow() };
    const found = this.shortening.found(id);
    if (!found) return refuse(409, "nothing_to_shorten", "There is nothing to summarize in this chat right now.");
    const { provider } = found.turn;
    if (this.providers.unready(provider) === "signed_out") await this.providers.seen(provider);
    const other = this.otherAccount(body);
    if (other) return other;
    const refusal = this.shortening.refusal(id, request) || this.providers.refusal(provider, found.turn.agent_settings.model);
    if (refusal) return refuse(409, refusal);
    // Looked at anew: an answer may have begun and ended meanwhile.
    const now = this.shortening.found(id);
    if (!now) return refuse(409, "nothing_to_shorten", "There is nothing to summarize in this chat right now.");
    return { status: 200, type: "text/event-stream", stream: this.shortening.start(id, request, now, this.permit(asked, id)).follow() };
  }

  follow({ query }, id) {
    const request = query.get("request_id") || "";
    const after = Number(query.get("after") || 0);
    if (!REQUEST.test(request) || !Number.isInteger(after) || after < 0) return refuse(422, "invalid_request");
    return json(200, this.live.read(id, request, after));
  }

  /** The person stops a project: these chats, and what those of them that coordinate have begun. */
  stopChats({ json: { chats } }) {
    if (!Array.isArray(chats) || !chats.length || chats.length > MOST_STOPPED || !chats.every((id) => ID.test(id))) return refuse(422, "invalid_request");
    return success({ chats: this.coordination.stop(chats) });
  }

  stop(_request, id, request) {
    if (!REQUEST.test(request)) return refuse(404, "not_running", "Request not found");
    if (this.runs.stop(id, request)) return json(200, { status: "stopping" });
    // A Stop that overtakes its own question keeps it from starting.
    if (!this.later.halted(id, request) && !this.reviews.halted(id, request) && !this.store.findTurn(id, turnId(id, request))) this.store.stopEarly(id, request);
    return json(200, { status: "not_running" });
  }

  /** A question that waits for memory begins now, on the person's click. It was asked already, so this grants nothing. */
  startAnyway(_request, id, request) {
    return this.runs.beginAnyway(id, request) ? json(200, { status: "started" }) : refuse(404, "not_running", "Request not found");
  }

  /** What consens put aside instead of deleting it. With `open`, one of the places `backups` named, it shows that folder here, or with `here` false only says where it is. With `later` the person put the word about their size away: that moves nothing, so any page of theirs may. */
  backups(asked) {
    const { open, here, later } = asked.json;
    if (later === true) { this.growth.putAway(); return success(); }
    if (open !== undefined && !/^[0-9a-f]{32}$/.test(open)) return refuse(422, "invalid_request");
    return this.copyAction(asked, "", "recovery", async () => {
      const { copies } = this.runs.projects;
      const result = open === undefined ? await backups(copies) : await openBackups(copies, open, this.show, here === true);
      if (open === undefined) this.growth.took(result);
      return result ? success(result) : refuse(404, "folder_gone", "This folder is not there any more.");
    });
  }

  /** How much of the computer is free: three numbers, for whoever may read the list of tasks. */
  async free() { return json(200, { ...await this.gauges.now(), easy: this.easy.shown() }); }

  /** What an update still waits for (work.mjs). */
  shownHolding() { return json(200, this.holding()); }

  async diagnose({ query }) {
    return json(200, await this.doctor.read(query.get("id") || "", query.get("key") || ""));
  }

  async repair(asked) {
    this.access.admit(asked, { always: true });
    return json(200, await this.doctor.repair(asked.json.id, asked.json.target));
  }

  /** The person wants this computer spared (easy.mjs). On, others wait for it, so where browsers are approved one of them has to say so. */
  spare(asked) {
    const { on } = asked.json;
    if (typeof on !== "boolean") return refuse(422, "invalid_request");
    if (on) this.access.admit(asked, { always: this.access.state.devices.length > 0 });
    this.goEasy(on);
    return json(200, { easy: this.easy.shown() });
  }

  /** Whether the AI may use this computer itself (computer_leave.mjs). On, it reaches everything there, so an approved browser says so. */
  letUse(asked) {
    const { on } = asked.json;
    if (typeof on !== "boolean") return refuse(422, "invalid_request");
    if (on) this.access.admit(asked, { always: this.access.state.devices.length > 0 });
    if (!this.runs.computer?.shown()) return refuse(422, "invalid_request");
    this.runs.computer.allow(on);
    return json(200, { computer: this.runs.computer.shown() });
  }

  /** Whether ChatGPT answers fast (fast.mjs). On, it can use up the plan sooner, so where browsers are approved one of them has to say so. */
  hasten(asked) {
    const { on } = asked.json;
    if (typeof on !== "boolean") return refuse(422, "invalid_request");
    if (on) this.access.admit(asked, { always: this.access.state.devices.length > 0 });
    this.fast.set(on);
    return json(200, { fast: { on: this.fast.on } });
  }

  /** The person lets this computer balance their plans (balancer.mjs). On, a conversation can go to another provider by itself, so where browsers are approved one of them has to say so. */
  async balance(asked) {
    const { on, lang } = asked.json;
    if (typeof on !== "boolean") return refuse(422, "invalid_request");
    if (on) this.access.admit(asked, { always: this.access.state.devices.length > 0 });
    await this.balancer.set(on, lang === "de" ? "de" : "en");
    return success({ balance: this.balancer.shown() });
  }

  /** What holds the memory. The names of the person's other programs are for an approved browser alone (load.mjs). */
  async shownLoad(asked) {
    const { others } = asked.json;
    if (others === true) this.access.admit(asked, { always: true });
    return json(200, await this.load.shown({ others: others === true }));
  }

  /** Ends what no chat stands for. Both are there again as soon as they are needed. */
  async freeLoad({ json: { kind } }) {
    if (!["browser", "ready"].includes(kind)) return refuse(422, "invalid_request");
    await this.load.free(kind);
    return json(200, { status: "stopped" });
  }

  // Windows can be one round apart in the same helper chat. Its note ID
  // stays the same when a retry picks up the newer request.
  noteKey(id, request, note) {
    return this.store.get(id)?.parent ? `${id} ${note}` : `${id} ${request} ${note}`;
  }

  async note(asked, id, request) {
    const { json: body } = asked;
    // A previous version of the computer may reconnect between upload and
    // delivery. It must reject the entire message rather than read just text.
    const pictures = body.image_text !== undefined || body.file_ids !== undefined;
    const words = pictures ? body.image_text : body.text;
    const text = typeof words === "string" ? words.trim() : "";
    const note = body.note_id === undefined ? randomBytes(6).toString("hex") : body.note_id;
    if (!text) return refuse(422, "invalid_request", "Write a message first.");
    if (!REQUEST.test(request) || typeof note !== "string" || !NOTE.test(note)) return refuse(422, "invalid_request");
    if (text.length > NOTE_CHARS) return refuse(413, "too_large");
    const gone = () => refuse(409, "not_running", "This response is no longer running. Send your message as a new one.");
    if (this.takenBack.has(this.noteKey(id, request, note))) return gone();
    const answers = readAnswers(body.answers);
    if (answers === false) return refuse(422, "invalid_request");
    if (this.runs.running.get(id)?.provider === "consens") return refuse(409, "not_possible", "This helper cannot be told anything while it is at work.");
    // What the agent and other helpers wrote takes no place from the person.
    if ([...this.runs.running.get(id)?.notes.values() || []].filter(({ fromAgent, read }) => !fromAgent && !read).length >= NOTES && !this.runs.knowsNote(id, request, note)) {
      return refuse(409, "too_many_notes", "Too many unread messages. Try again after the next step.");
    }
    // A helper that is over goes on with it, as long as the answer it helps does.
    const run = this.runs.of(id).find((one) => one.request === request) || this.runs.helpers.of(id)?.run;
    const owner = this.runs.owner(id);
    const images = [];
    // The same message once more: what it answers is settled by itself.
    const repeated = this.runs.knowsNote(id, request, note) || this.store.findTurn(id, turnId(id, request))?.agent_activity.some((item) => item.from_user && item.id.endsWith(`/note-${note}`));
    if (answers && !repeated && !answerable(this.store.get(id), answers)) return refuse(409, "questions_changed");
    if (pictures) {
      const ids = body.file_ids;
      if (body.text !== undefined || !Array.isArray(ids) || !ids.length || ids.length > FILES || new Set(ids).size !== ids.length
          || ids.some((key) => typeof key !== "string" || !ID.test(key))) return refuse(422, "invalid_request");
      for (const key of ids) {
        const file = this.store.file(id, key);
        const proof = body.attached?.[key];
        if (file?.kind !== "upload" || file.turn_id || file.status !== "ready" || !/^image\/(png|jpeg|webp|gif)$/.test(file.mime)
            || typeof proof?.name !== "string" || fileName(proof.name) !== file.name) return refuse(409, "file_changed");
        const bytes = this.store.bytes(id, key);
        if (bytes.length > MAX_FILE || proof.sum !== sumOf(bytes) || pictureOf(bytes)?.mime !== file.mime) return refuse(409, "file_changed");
        images.push({ id: key, name: file.name, mime: file.mime, size: bytes.length, data: bytes.toString("base64") });
      }
    }
    if (run && !this.access.enter(asked, { access: run.place.access, always: keyed(owner) }).signed) this.runs.unsigned(id);
    if (await this.runs.note(id, request, { id: note, text, dictated: body.dictated === true, images })) {
      this.fixer.spoken(owner.id);
      if (answers && !repeated && !owner.parent && owner.id === id) this.runs.questions.said(id, note, answers);
      if (body.now !== true) return json(200, { status: "added", id: note });
      const now = await this.runs.hurry(id, note);
      return json(200, { status: now ? "added" : "waiting", id: note, now });
    }
    // A repeat whose first delivery the finished answer already took in.
    const turn = this.store.findTurn(id, turnId(id, request));
    const read = turn?.agent_activity.some((item) => item.from_user && item.id.endsWith(`/note-${note}`) && item.text === text
      && JSON.stringify(item.note_files?.map(file => file.id) || []) === JSON.stringify(images.map(file => file.id)));
    return read ? json(200, { status: "added", id: note }) : gone();
  }

  /**
   * The person takes a message back that the answer has not read. Either that or
   * it was read, never both. Asked again it says the same, and one that comes
   * only after this counts as taken back.
   */
  async withdraw(_request, id, request, note) {
    if (!REQUEST.test(request) || !NOTE.test(note)) return refuse(422, "invalid_request");
    if (!await this.runs.withdraw(id, request, note)) return refuse(409, "note_read", "The model already has this message.");
    const key = this.noteKey(id, request, note);
    this.takenBack.set(key, true);
    setTimeout(() => this.takenBack.delete(key), 60_000).unref();
    return json(200, { status: "withdrawn" });
  }

  /** `waiting`: it cannot be read sooner than at the next step, for example because the answer has not begun. */
  async hurry(_request, id, request, note) {
    return this.runs.knowsNote(id, request, note) ? json(200, { status: await this.runs.hurry(id, note) ? "now" : "waiting" })
      : refuse(409, "not_running", "This response is no longer running. Send your message as a new one.");
  }

  folderAuto(asked) {
    const { on } = asked.json;
    if (typeof on !== "boolean") return refuse(422, "invalid_request");
    if (on) return refuse(403, asked.json.proof ? "access_denied" : "proof_required");
    this.access.turnOff();
    return success({ full_auto: this.access.fullAuto });
  }

  setupCommands(asked) {
    this.access.admit(asked, { always: true });
    const path = this.access.grants("folder") && this.access.path(asked.folder);
    if (!path || !this.access.usable({ path })) return missing();
    const { remove } = asked.json;
    if (remove !== undefined && !/^[0-9a-f]{64}$/.test(remove)) return refuse(422, "invalid_request");
    return success({ setups: this.runs.setups.list(path, remove) });
  }

  original(asked) {
    const { folder, json: { on, consent } } = asked;
    if (typeof on !== "boolean" || (on && consent !== 2)) return refuse(422, "invalid_request");
    this.access.setOriginal(folder, on ? this.access.admit(asked, { always: true }) : "");
    this.runs.enforce();
    this.hosting.enforce();
    return success({ original: this.access.original(folder) });
  }

  shownAccess({ query }) {
    const key = query.get("key") || "";
    const ways = (id) => Object.fromEntries(LEVELS.map((level) => [level, this.providers.commands(id, level) || "off"]));
    // A question that is over by now must not stand in the same answer as open.
    this.windows?.check?.();
    const shown = this.access.shown(KEY.test(key) ? key : "", Object.fromEntries(PROVIDERS.map((id) => [id, ways(id)])));
    const window = this.windows?.status || (!this.terminal ? this.access.windowStatus || "ready" : "");
    const local = { retry: this.access.retry, running: this.runs.usingFolders, folder: this.windows?.folderStatus === "terminal" && !this.access.asking ? "ready" : this.windows?.folderStatus };
    return json(200, { ...(window && { access_window: window, local }), ...shown, folder_icons: true, auto_folder: true, tools: this.extras.shown(), later: { auto: this.later.auto }, easy: { on: this.easy.on }, fast: { on: this.fast.on }, balance: this.balancer.shown(), ...(this.runs.computer?.shown() ? { computer: this.runs.computer.shown() } : {}) });
  }

  /** What a person at the computer has to type where no window opens. */
  typed(command) {
    if (["access", "folder"].includes(command) && this.windows) return {};
    return this.terminal && !this.windows?.able ? { command: `consens-connect ${command}` } : {};
  }

  askAccess({ json: { what, tool, stop } }) {
    if (what === "restrict") {
      if (this.runs.usingFolders && stop !== true) return refuse(409, "busy");
      this.access.restrict();
      if (this.windows) this.windows.status = "ready";
      return success({});
    }
    if (what === "tool") {
      this.extras.ask(TOOL.test(tool) ? tool : "");
      return json(202, { asking: what, ...(this.terminal ? { command: "consens-connect asks" } : {}) });
    }
    return json(202, { asking: this.access.ask(what), ...this.typed(what) });
  }

  askDevice(asked) {
    return json(202, { ...this.access.requestDevice(asked), ...this.typed("asks") });
  }

  removeDevice({ key }) {
    this.access.removeDevice(key);
    return success({});
  }

  removeFolder({ folder }) {
    this.access.removeFolder(folder);
    return success({});
  }

  removeTool({ tool }) {
    this.access.dropTool(tool);
    return success({});
  }

  /** The page to log in opens on somebody's screen, as in `openFolder`. */
  logInTool(asked) {
    this.access.admit(asked, { always: true });
    if (!PROVIDERS.includes(asked.json.provider)) return refuse(422, "invalid_request");
    this.extras.logIn(asked.tool, asked.json.provider);
    return json(202, { state: "opening" });
  }

  /** Down only, and from anywhere: taking something away needs no proof. */
  lower({ json: { access } }, id) {
    if (!LEVELS.includes(access)) return refuse(422, "invalid_request");
    const project = publicProject(this.store.get(id));
    if (above(access, project.access)) throw new Refusal(409, "access_denied");
    if (access === "folder" && !this.access.folder(project.id, access)) throw new Refusal(409, "folder_needed", { project });
    this.runs.lower(id, access);
    this.hosting.enforce();
    return json(200, { project: publicProject(this.store.get(id)) });
  }

  /**
   * Full auto of a chat (runs.mjs `auto`). On, it is a yes to all that is still
   * to come, so an approved browser says it, as with more access. Off, it takes
   * something away and needs no proof.
   */
  auto(asked, id) {
    const { on } = asked.json;
    if (typeof on !== "boolean") return refuse(422, "invalid_request");
    let device = "";
    if (on) {
      const { id: folder, access } = publicProject(this.store.get(id));
      this.access.place(this.store.get(id), { id: folder, access });
      this.allSigned(id);
      device = this.access.admit(asked, { access, folder, always: true });
      if (access === "own" || asked.json.consent !== 2 || this.runs.rests) return refuse(409, "access_changed", "", { project: publicProject(this.store.get(id)) });
    }
    this.runs.setAuto(id, on, device);
    return json(200, { project: publicProject(this.store.get(id)) });
  }

  /** The AI reads all that was said before, and somebody without a key may have said it. */
  allSigned(id) {
    const chat = this.store.get(id);
    if (chat.turn_count && !chat.signed) throw new Refusal(409, "chat_unsigned", { project: publicProject(chat) });
  }

  decide(asked, id, request) {
    const { json: body } = asked;
    if (!REQUEST.test(request) || typeof body.id !== "string" || !ACTIONS.includes(body.action)) return refuse(422, "invalid_request");
    const hold = this.runs.running.get(id)?.holds?.hold;
    // A yes is for what stood on the card, letter by letter. `shown` is missing only from pages that do not know it yet: it is signed with the rest.
    if (hold?.id === body.id && body.action !== "deny" && body.shown !== undefined && body.shown !== sumOf(JSON.stringify(hold))) return refuse(409, "hold_changed", "This is not the question that was shown.");
    if (hold?.id === body.id && body.action !== "deny" && !this.access.enter(asked, { always: hold.proof || keyed(this.runs.owner(id)) }).signed) this.runs.unsigned(id);
    const wrong = this.runs.decide(id, request, body.id, body);
    if (wrong === "gone") return refuse(409, "not_running", "This response is no longer running.");
    if (wrong === "over") return refuse(409, "hold_over", "This question is over.");
    return wrong ? refuse(422, "invalid_request") : json(200, { status: "decided" });
  }

  changedLines(_request, id, turn, index) {
    const found = this.changes.lines(id, turn, Number(index));
    return found ? json(200, found) : refuse(404, "changes_gone", "These changes are not available any more.");
  }

  folder(_request, id) {
    const place = this.runs.placeOf(id);
    const chat = this.store.get(id), { folder, moved } = chat, project = place && place !== folder;
    const rests = [...new Set([...(chat.rests || []), chat.rest, moved?.kept])].filter((one) => one && fs.existsSync(one)).map((one) => path.basename(one)), kept = rests.length ? { kept: rests.at(-1), rests } : {};
    return json(200, { ...kept, ...(this.runs.projects.may(chat, () => true) ? { clears: true } : {}), ...(this.runs.projects.planted(chat.twin?.id) ? { tree: true } : {}), ...(!chat.twin && moved?.stands ? { stands: plainText(moved.stands, 200) } : {}), ...(!chat.twin && chat.resume ? { resumes: true, ...(chat.resume.branch ? { goes: plainText(chat.resume.branch, 200) } : {}) } : {}), here: Boolean(place), ...(!place && this.runs.projects.absent(id) ? { missing: true } : {}), branch: project ? plainText(branchOf(place, this.access.home), 200) : "" });
  }

  /** A window opens on somebody's screen, so an approved browser has to ask for it, on every level. */
  async openFolder(asked, id) {
    this.access.admit(asked, { always: true });
    const place = this.runs.placeOf(id);
    if (!place) return refuse(404, "folder_gone", "This folder cannot be used any more.");
    try {
      await this.show(place);
    } catch {
      return refuse(409, "folder_closed", "The folder could not be opened.");
    }
    return json(200, { status: "open" });
  }

  /** The branch that of a chat goes into: that of its pull request, else the one its worktree was made for. */
  goal(id) {
    const meant = this.runs.projects.meantFor(id);
    return (...of) => this.pulls.into(...of) || meant;
  }

  /**
   * How the project of a chat stands in Git (repository.mjs), with whatever is
   * in it, also what no answer ever touched: so an approved browser has to ask.
   * The pull request is a question of its own, for that one leaves the computer
   * and takes longer.
   */
  async standing(asked, id) {
    this.access.admit(asked, { always: true });
    const { repository } = asked.json;
    if (repository !== undefined && typeof repository !== "string") return refuse(422, "invalid_request");
    const place = this.runs.placeOf(id);
    if (!place) return json(200, { repositories: [] });
    const into = this.goal(id);
    const found = await this.repository.state(place, { repository, into });
    if (this.runs.placeOf(id) !== place) return json(200, { repositories: [] });
    const checked = await Promise.all(found.repositories.map(async (one) => {
      const { folder } = one;
      const verify = () => one.unreadable ? null : this.repository.view(place, folder, into).catch(() => null);
      let view = await verify();
      // A commit or a PR lookup can move the comparison while Git counts files.
      // Retry just this checkout once, without mutating the shared state() result.
      if (view && view.basis !== one.basis) {
        if (this.runs.placeOf(id) !== place || !this.repository.allowed(place, folder)) return { folder, unreadable: true };
        one = await this.repository.status(place, folder, into);
        view = this.runs.placeOf(id) === place ? await verify() : null;
      }
      if (!view) return { folder, unreadable: true };
      if (view.basis !== one.basis) return { folder, basisChanged: true };
      const from = view.origin;
      const pull = from && this.pulls.kept(from.address, from.branch, from.source);
      const fixing = from && this.fixer.shown(from, pull?.number, pull);
      return { ...one, ...(from && this.pulls.asks(from.address) ? { asks: true, ...this.pulls.freshness(from) } : {}), ...(pull ? { pull: publicPull(pull) } : {}), ...(fixing ? { fixing } : {}) };
    }));
    if (this.runs.placeOf(id) !== place) return json(200, { repositories: [] });
    const wholes = checked.map((one) => (one.files ? this.whole.of(place, one, id) : null));
    const reviews = this.objections.of(place, checked.map(({ folder, names = new Set() }, index) => ({ folder, names, whole: wholes[index] })), id);
    const repositories = checked.map(({ names: _, ...one }, index) => one.files
      ? { ...one, review: { ...reviews[index], ...(wholes[index] ? { whole: wholes[index].shown } : {}) } }
      : one);
    return json(200, { ...found, repositories });
  }

  async standingLines(asked, id) {
    const { json: { repository = "", path: name, from = "", seen = "" } } = asked;
    if ([repository, name, from, seen].some((one) => typeof one !== "string") || !name) return refuse(422, "invalid_request");
    this.access.admit(asked, { always: true });
    const place = this.runs.placeOf(id);
    const lines = place && await this.repository.lines(place, { repository, path: name, from, seen }, { into: this.goal(id) }).catch(() => null);
    return lines && this.runs.placeOf(id) === place ? json(200, lines) : refuse(404, "changes_gone", "These changes are not available any more.");
  }

  /** One of the plans reads all of the branch, on a click. It runs on here, and `/git` tells how far it is. */
  async reviewWhole(asked, id) {
    const { json: body } = asked;
    const signedIn = this.providers.now();
    const { repository = "", client_request_id: request, reasoning_effort: effort = "default" } = body;
    const { provider, model } = planModel(body.model_id);
    if (!REQUEST.test(request || "") || typeof repository !== "string") return refuse(422, "invalid_request");
    if (!provider || !validModel(model) || !(effort === "default" || validEffort(effort))) return refuse(422, "model_unavailable");
    this.access.admit(asked, { always: true });
    // It is the work that is read, and the operator can close that.
    if (!this.checks.depths.includes("work")) return refuse(409, "not_possible", "This cannot be checked right now.");
    if (this.providers.refusal(provider, model) === "signed_out") await this.providers.seen(provider);
    const other = this.otherAccount(body);
    if (other) return other;
    const refusal = this.providers.refusal(provider, model) || await this.whole.ask(id, repository, {
      request, provider, model, label: this.providers.label(provider, model), effort: effort === "default" ? "" : effort, own: ownWords(body.reviewer_instructions),
      whose: this.runs.gate.chosen(provider, signedIn), into: this.goal(id),
    });
    return refusal ? refuse(refusal === "folder_gone" || refusal === "changes_gone" ? 404 : 409, refusal) : json(200, { status: "running" });
  }

  async pull(asked, id) {
    const { json: { repository = "", soon = false, refresh = false, basis = "", number } } = asked;
    if (typeof repository !== "string" || typeof soon !== "boolean" || typeof refresh !== "boolean" || typeof basis !== "string"
      || (number !== undefined && (!Number.isSafeInteger(number) || number < 1))) return refuse(422, "invalid_request");
    this.access.admit(asked, { always: true });
    const place = this.runs.placeOf(id);
    const read = () => place && this.repository.view(place, repository, this.goal(id)).catch(() => null);
    const before = await read(), from = before?.origin;
    if (this.runs.placeOf(id) !== place || (basis && basis !== before?.basis)) return json(200, { basisChanged: true, pull: null });
    const active = from && this.fixer.activeNumber(from);
    if (number && active && number !== active) return refuse(409, "not_possible");
    const key = from && this.pulls.key(from.address, from.branch, from.source);
    const answer = from && await this.pulls.of(from.address, from.branch, from.source, { soon, number, active, refresh });
    // An explicit choice can change the target, but only on the checkout it was made for.
    if (from) {
      const after = await read(), current = after?.origin;
      if (this.runs.placeOf(id) !== place || current?.branch !== from.branch || current.commit !== from.commit || current.address !== from.address
        || current.source !== from.source || (basis && !number && after.basis !== basis)) return json(200, { basisChanged: true, pull: null });
    }
    if (from && key !== this.pulls.key(from.address, from.branch, from.source)) {
      return number ? refuse(409, "not_possible") : json(200, { pull: null, checkedAt: null, stale: true, fixing: null });
    }
    // A concurrent selection can change the PR without changing its target.
    // Return the same snapshot that checkedAt and stale describe.
    const pull = from && this.pulls.kept(from.address, from.branch, from.source);
    if (number && (answer?.number !== number || pull?.number !== number)) return refuse(409, "not_possible");
    return json(200, { pull: publicPull(pull) || null, ...(from ? this.pulls.freshness(from) : {}), fixing: from ? this.fixer.shown(from, pull?.number, pull) : null });
  }

  async job(asked, id) {
    const { repository = "", basis = "", number, job, rerun } = asked.json;
    if (typeof repository !== "string" || typeof basis !== "string" || !basis || !Number.isSafeInteger(number) || number < 1 || typeof job !== "string" || !/^[0-9a-f]{64}$/.test(job) ||
        (rerun !== undefined && (typeof rerun !== "string" || !/^[0-9a-f]{40}$/.test(rerun)))) return refuse(422, "invalid_request");
    const project = publicProject(this.store.get(id));
    const device = this.access.admit(asked, { always: true, access: project.access, folder: project.id });
    if (!project.id || project.access === "own") return refuse(403, "access_denied");
    this.access.place(this.store.get(id), project);
    const place = this.runs.placeOf(id);
    const read = () => place && this.repository.view(place, repository, this.goal(id)).catch(() => null);
    const before = await read(), from = before?.origin;
    if (!from || basis !== before.basis) return refuse(409, "not_possible");
    const still = async () => {
      const after = await read(), current = after?.origin;
      const now = publicProject(this.store.get(id));
      const active = this.fixer.activeNumber(from);
      return current && after.basis === before.basis && current.address === from.address && current.source === from.source && current.branch === from.branch &&
        (!active || active === number) && now.id === project.id && now.access === project.access &&
        this.runs.placeOf(id) === place && this.access.still({ ...project, device });
    };
    const result = await this.pulls.job(from, { number, job, rerun }, still).catch(() => null);
    return result ? json(200, result) : refuse(409, "not_possible");
  }

  /** Failed checks of this pull request go to the AI of this chat by themselves from now on, or no longer (check_fixer.mjs). It is said now, so it needs now what a message needs. */
  async fixChecks(asked, id) {
    const { json: body } = asked;
    const { repository = "", on, number, words, timezone, check } = body;
    if (typeof repository !== "string" || typeof on !== "boolean" || !Number.isSafeInteger(number)) return refuse(422, "invalid_request");
    if (on) await this.providers.recheck();
    const other = on && this.otherAccount(body);
    if (other) return other;
    // Every try goes to whoever is signed in now, also where somebody else is by the time GitHub has answered.
    const signedIn = this.providers.now();
    const { id: folder, access } = publicProject(this.store.get(id));
    if (on) this.access.place(this.store.get(id), { id: folder, access });
    const device = this.access.admit(asked, { access, folder, always: true });
    const place = this.runs.placeOf(id);
    const from = place && await this.repository.origin(place, repository);
    if (!from) return refuse(404, "folder_gone", "This folder cannot be used any more.");
    const active = this.fixer.activeNumber(from);
    if (active && active !== number) return refuse(409, "not_possible");
    if (!on) this.fixer.unset(from);
    const code = on ? await this.fixer.set(id, repository, from, { device, access }, { number, words, check, signedIn, timezone: typeof timezone === "string" ? timezone : "" }) : "";
    const since = code === "signed_out" && this.otherAccount(body);
    if (since) return since;
    if (code) return refuse(code === "invalid_request" ? 422 : 409, code, "", { recoverable: false });
    return json(200, { fixing: this.fixer.shown(from, number) });
  }

  /** Names of files and folders where the chat works, for an "@" on the page. The words are in the body, for an address ends up in logs. */
  async findFiles({ json: { words } }, id) {
    if (typeof words !== "string") return refuse(422, "invalid_request");
    const place = this.runs.placeOf(id);
    return json(200, place ? await this.lookup.find(place, words) : { files: [], more: false });
  }

  /** The text of a file an answer names. It may be one no answer ever read, so an approved browser has to ask. */
  async namedFile(asked, id) {
    const { json: { path: said } } = asked;
    if (typeof said !== "string" || !said || said.length > 2000) return refuse(422, "invalid_request");
    this.access.admit(asked, { always: true });
    const place = this.runs.placeOf(id);
    if (!place) return refuse(404, "folder_gone", "This folder cannot be used any more.");
    const { folder, renamed } = this.store.get(id);
    try {
      return json(200, await namedFile(place, said, (words) => this.lookup.find(place, words), place === folder ? renamed?.from : ""));
    } catch (error) {
      if (!["file_gone", "file_unclear", "file_unreadable"].includes(error.code)) throw error;
      return refuse(error.code === "file_gone" ? 404 : 409, error.code, "This file cannot be shown.");
    }
  }

  /** The same before a chat has its first message. Nobody was ever let into this folder for it yet, so an approved browser has to ask. */
  async findFilesIn(asked) {
    const { folder, json: { words } } = asked;
    if (typeof words !== "string") return refuse(422, "invalid_request");
    this.access.admit(asked, { always: true });
    const place = this.access.grants("folder") ? this.access.path(folder) : "";
    return json(200, place && this.access.usable({ path: place }) ? await this.lookup.find(place, words) : { files: [], more: false });
  }

  icon(asked) {
    this.access.admit(asked, { always: true });
    const place = this.access.grants("folder") && this.access.path(asked.folder);
    const image = place && this.access.usable({ path: place }) ? folderIcon(place, asked.json.dark === true) : "";
    return json(200, { image });
  }

  /** The branches a chat's worktree can begin with, before its first message. Null where the folder can have none and a chat gets a copy. */
  async branchesIn(asked) {
    this.access.admit(asked, { always: true });
    const place = this.access.grants("folder") && this.access.path(asked.folder);
    const found = place && this.access.usable({ path: place }) ? await this.runs.projects.copies.branches(place).catch(() => null) : null;
    // One that nobody can read as it is would be another one once it is sent back.
    const said = (name) => (plainText(name, 200) === name ? name : "");
    return json(200, { branches: found && { current: said(found.current), first: said(found.first), names: found.names.filter(said) } });
  }

  /** What Claude and ChatGPT do on a schedule was never said to consens, so only an approved browser reads it. */
  async scheduled(asked) {
    this.access.admit(asked, { always: true });
    return json(200, await this.schedules.read());
  }

  /** A run Claude's app did, as a chat (opened.mjs). It holds what an approved browser alone may read, so one has to ask for it. */
  async openRun(asked) {
    const { json: { task, run, title = "" } } = asked;
    if (!RUN.test(task || "") || !RUN.test(run || "") || typeof title !== "string") return refuse(422, "invalid_request");
    this.access.admit(asked, { always: true });
    const chat = await this.opened.open({ task, run, title: deriveTitle(title) });
    return json(201, { status: "success", chat_id: chat.id, bookmark_meta: bookmarkMeta(chat) });
  }

  /** What the person had this computer do at set times (planned.mjs): as much theirs to read, on any page, as the chats its runs stand in. */
  listPlanned() {
    return json(200, this.planned.list());
  }

  /** Each of these begins work nobody watches, so an approved browser has to sign for it, on every level. */
  async plan(asked) {
    const { json: { id, chat = "", proof: _proof, sign_in: _signIn, ...given } } = asked;
    if (!ID.test(id || "") || !(chat === "" || ID.test(chat))) return refuse(422, "invalid_request");
    const key = this.access.admit(asked, { always: true });
    const original = this.schedules.originals?.get(given.taken);
    return json(201, { task: this.planned.shown(await this.planned.create({ ...given, id, chat }, key, (one) => this.asked(one), original)) });
  }

  async replan(asked) {
    const { task, json: { proof: _proof, sign_in: _signIn, ...given } } = asked;
    // It only ends something.
    if (given.enabled === false && Object.keys(given).length === 1) return json(200, { task: this.planned.shown(this.planned.pause(task)) });
    const other = !(typeof given.project_instructions === "string" && Object.keys(given).length === 1) && this.otherAccount(asked.json);
    if (other) return other;
    const key = this.access.admit(asked, { always: true });
    if (typeof given.project_instructions === "string" && Object.keys(given).length === 1) {
      const { ok, guide } = said(given);
      return ok ? json(200, { task: this.planned.shown(this.planned.guide(task, guide)) }) : refuse(422, "invalid_request", "Project instructions are too long");
    }
    return json(200, { task: this.planned.shown(await this.planned.change(task, given, key, (one) => this.asked(one))) });
  }

  async runPlanned(asked) {
    const { task, json: { request } } = asked;
    if (typeof request !== "string" || !REQUEST.test(request)) return refuse(422, "invalid_request");
    const key = this.access.admit(asked, { always: true });
    return json(202, { task: this.planned.shown(await this.planned.runNow(task, request, key)) });
  }

  unplan({ task }) {
    this.planned.delete(task);
    return success({});
  }

  /** Puts a program on this computer, so only an approved browser asks for it. How it goes, the state of the provider says. */
  async installProgram(asked) {
    this.access.admit(asked, { always: true });
    const { proof, ...body } = asked.json;
    const action = Object.keys(body).length ? body.action : "install";
    const keys = action === "update" && asked.plan === "claude" ? ["action", "target"] : ["action"];
    if (!["install", "update"].includes(action) || Object.keys(body).some(key => !keys.includes(key))) return refuse(422, "invalid_request");
    // Acknowledge only after the program was rechecked. The download can outlive the request.
    await new Promise((resolve, reject) => {
      this.install(asked.plan, action, resolve, body.target).then(resolve, reject);
    });
    return json(202, {});
  }

  chatGPTLogin({ json: { action, id } }) {
    const plans = this.providers;
    if (!plans.allowed.includes("chatgpt")) return refuse(403, "not_eligible");
    if (typeof id !== "string" || !KEY.test(id)) return refuse(422, "invalid_request");
    if (action === "cancel") {
      // Closing immediately can put this request ahead of "start" on the line.
      this.cancelledLogins ||= new Set();
      this.cancelledLogins.add(id);
      if (this.cancelledLogins.size > 64) this.cancelledLogins.delete(this.cancelledLogins.values().next().value);
      plans.cancelLogin(id);
    } else if (action === "reopen") {
      if (plans.signing?.id !== id || plans.states.chatgpt.downloading) return refuse(409, "program_changed");
      plans.login(id);
    } else if (action === "start") {
      if (this.cancelledLogins?.has(id)) return refuse(409, "cancelled");
      if (plans.signing || plans.leaving || ["installing", "signing_in"].includes(plans.states.chatgpt.state)) return refuse(409, "provider_busy");
      plans.login(id);
    } else return refuse(422, "invalid_request");
    return json(202, {});
  }

  async signInToClaude(asked) {
    this.access.admit(asked, { always: true });
    if (Object.keys(asked.json).some(key => key !== "proof")) return refuse(422, "invalid_request");
    if (!this.providers.allowed.includes("claude")) return refuse(403, "not_eligible");
    const { signIn } = this.providers.drivers.claude || {};
    const window = await signIn?.serve(this.providers);
    return json(200, { window: window || "unavailable", ...(signIn?.attempt?.window === window && { at: signIn.attempt.at }) });
  }

  async checkClaude() {
    if (!this.providers.allowed.includes("claude")) return refuse(403, "not_eligible");
    // A check started before the click may still be reading a stale keychain entry.
    if (this.providers.looking.claude) await this.providers.looking.claude;
    if (this.providers.allowed.includes("claude")) await this.providers.refresh("claude");
    if (!this.providers.allowed.includes("claude")) return refuse(403, "not_eligible");
    return json(200, { state: this.providers.states.claude.state });
  }

  /** Opens the maker's page in the browser of this computer. Nothing of the sign-in itself comes back here. */
  signInToGemini(asked) {
    this.access.admit(asked, { always: true });
    this.signIn(asked.json.verify === true);
    return json(202, {});
  }

  /** The programs that go on after an answer of this chat (hosting.mjs). */
  shownProjects(_request, id) {
    return json(200, { projects: this.hosting.list(id) });
  }

  async openBrowser(asked, id) {
    return json(200, await this.hosting.openBrowser(asked, id));
  }

  async openSimulator(asked, id) {
    return json(200, await this.hosting.openSimulator(asked, id));
  }

  async openProject(asked, id, project) {
    return json(200, await this.hosting.open(asked, id, project));
  }

  closeProject({ json: body }, id, project) {
    this.hosting.close(id, project, body);
    return success({});
  }

  async projectAgain(asked, id, project) {
    return json(200, { id: await this.hosting.again(asked, id, project), projects: this.hosting.list(id) });
  }

  async stopProject(_request, id, project) {
    await this.hosting.stop(id, project);
    return json(200, { projects: this.hosting.list(id) });
  }

  files(_request, id) {
    // What was kept of the person's own is found at the change it belongs to.
    return json(200, { files: this.store.files(id).filter((file) => !isKept(file)) });
  }

  /** The name comes as encodeURIComponent wrote it, because it travels in a header. */
  upload({ query, body }, id, fileId) {
    let given = query.get("name") || "";
    try {
      given = decodeURIComponent(given);
    } catch { /* a plain name with a percent sign in it */ }
    const name = fileName(given);
    if (!body.length) return refuse(422, "invalid_request", "This file is empty.");
    // It came out of an answer that was carried here.
    const turn = query.get("turn") || "";
    const known = this.store.file(id, fileId);
    if (known) {
      // The upload may have reached disk just before the turn that names it failed.
      if (turn && known.kind === "upload" && known.turn_id === turn && this.carried.takes(id, turn)) this.carried.brought(id, turn, known);
      return json(200, { file: known });
    }
    if (turn && !this.carried.takes(id, turn)) return refuse(409, "chat_moved_on");
    const { width, height } = (turn && pictureOf(body)) || {};
    const file = {
      id: fileId, name, title: "", mime: typeOf(name), size: body.length, status: "ready", created_at: new Date().toISOString(), kind: "upload", ...(turn ? { turn_id: turn } : {}), ...(width && height ? { width, height } : {}),
    };
    this.store.saveFile(id, file, body);
    if (turn) {
      try {
        this.carried.brought(id, turn, file);
      } catch (error) {
        try {
          const saved = this.store.findTurn(id, turn);
          if (saved && !saved.brought?.some((one) => one.id === fileId)) this.store.dropFile(id, fileId);
        } catch { /* the next upload can complete the link */ }
        throw error;
      }
    }
    return json(200, { file });
  }

  download(_request, id, fileId) {
    const file = this.store.file(id, fileId);
    if (!file) return refuse(404, "file_not_found", "File not found");
    return { status: 200, type: file.mime, file: this.store.path(id, "files", fileId), length: file.size };
  }
}
