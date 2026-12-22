/**
 * What the page may ask of this computer. Its own list of methods and paths:
 * whatever the server lets through, anything else is 404 here.
 */
import { randomBytes } from "node:crypto";

import { LEVELS, Refusal, above, keyed, publicProject } from "./access.mjs";
import { ownWords } from "./checks.mjs";
import { FAILURES, bookmarkMeta, chatMeta, finalFrame, publicReview, publicTurn, turnId } from "./frames.mjs";
import { noSpace } from "./paths.mjs";
import { validEffort, validModel } from "./policy.mjs";
import { REVIEWED_CHARS, reviewMaterial } from "./review.mjs";
import { ID, deriveTitle, sessionsOf } from "./store.mjs";
import { MAX_FILE, removeEmptyWorkspace, typeOf } from "./workspace.mjs";

export const JSON_LIMIT = 1024 * 1024;
const KEY = /^[0-9a-f]{32}$/;
const ACTIONS = ["continue", "always", "deny", "choose", "steer"];
const REQUEST = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NOTE = /^[0-9a-f]{12,32}$/;
const QUESTION_CHARS = 200_000;
const NOTE_CHARS = 4000;
const NOTES = 20;
const FILES = 5;

const json = (status, value) => ({ status, type: "application/json", body: JSON.stringify(value) });
const success = (value) => json(200, { status: "success", ...value });
const refuse = (status, code, error, extra = {}) => json(status, { error: error || FAILURES[code] || code, code, ...extra });
const reviewed = (turn, extra = {}) => json(200, { chat_id: turn.chat_id, turn_id: turn.id, review: turn.agent_review ? publicReview(turn) : null, ...extra });
const missing = () => refuse(404, "chat_not_found", "Chat not found");

const page = (query, standard, most) => {
  const limit = Number(query.get("limit") || standard);
  return { cursor: query.get("cursor") || "", limit: Number.isInteger(limit) ? Math.min(most, Math.max(1, limit)) : standard };
};

export class Api {
  /** `terminal`: nobody sees a window here, so a question names the command that answers it. */
  constructor({ store, live, runs, reviews, checks, providers, access, undo, terminal = false, forgetSessions = () => {}, log = () => {} }) {
    Object.assign(this, { store, live, runs, reviews, checks, providers, access, undo, terminal, forgetSessions, log });
    const chat = "([0-9a-f]{32})";
    const part = "([^/]{1,200})";
    this.routes = [
      ["GET", "/bookmarks", this.list],
      ["GET", `/bookmarks/${chat}/conversation`, this.conversation],
      ["PATCH", `/bookmarks/${chat}/title`, this.rename],
      ["PATCH", `/bookmarks/${chat}/pin`, this.pin],
      ["POST", "/chats", this.create],
      ["DELETE", `/chats/${chat}`, this.remove],
      ["POST", "/agent", this.ask],
      ["POST", "/usage", this.usage],
      ["GET", `/agent/chats/${chat}/live`, this.follow],
      ["POST", `/agent/chats/${chat}/requests/${part}/stop`, this.stop],
      ["POST", `/agent/chats/${chat}/requests/${part}/notes`, this.note],
      ["POST", `/agent/chats/${chat}/requests/${part}/notes/${part}/now`, this.hurry],
      ["POST", `/agent/chats/${chat}/turns/([0-9a-f]{32})/review`, this.review],
      ["PATCH", `/agent/chats/${chat}/turns/([0-9a-f]{32})/review`, this.checked],
      ["GET", `/files/${chat}`, this.files],
      ["PUT", `/files/${chat}/([0-9a-f]{32})`, this.upload],
      ["GET", `/files/${chat}/([0-9a-f]{32})`, this.download],
      ["GET", "/access", this.shownAccess],
      ["POST", "/access/ask", this.askAccess],
      ["POST", "/access/devices", this.askDevice],
      ["DELETE", "/access/devices/(?<key>[0-9a-f]{32})", this.removeDevice],
      ["DELETE", "/access/folders/(?<folder>[0-9a-f]{12})", this.removeFolder],
      ["PATCH", `/chats/${chat}/access`, this.lower],
      ["POST", `/agent/chats/${chat}/requests/${part}/hold`, this.decide],
      ["GET", `/chats/${chat}/turns/([0-9a-f]{32})/changes/(\\d{1,3})`, this.changedLines],
      ["POST", `/chats/${chat}/turns/([0-9a-f]{32})/(undo|redo)`, this.takeBack],
    ].map(([method, path, handler]) => ({ method, path: new RegExp(`^${path}$`), pattern: path, handler }));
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
      if (chat && !this.store.get(chat)) return missing();
      return await route.handler.call(this, request, ...(chat ? [chat, ...rest] : []));
    } catch (error) {
      if (error instanceof Refusal) return refuse(error.status, error.code, error.words, { recoverable: false, ...error.extra });
      if (error.code === "invalid_cursor") return refuse(400, "invalid_cursor");
      this.log("request_failed", { route: route.pattern, error: error.code || error.name });
      return refuse(500, noSpace(error) ? "disk_full" : "provider_error");
    }
  }

  list({ query }) {
    const { page: rows, pinned, ...more } = this.store.list(page(query, 35, 100));
    return success({ bookmarks: rows.map(bookmarkMeta), ...more, pinned: pinned.map(bookmarkMeta) });
  }

  conversation({ query }, id) {
    const { turns, ...more } = this.store.conversation(id, page(query, 50, 100));
    const running = turns.findLast((turn) => turn.status === "pending");
    return success({
      chat_id: id, turns: turns.filter((turn) => turn.status !== "pending").map((turn) => publicTurn(this.shown(turn))), ...more,
      running: running ? {
        id: running.id, question: running.question, client_request_id: running.client_request_id, position: running.position,
        attachments: publicTurn(running).attachments || [],
        agent_settings: { selection: running.agent_settings.selection, file_ids: running.agent_settings.file_ids, project: running.agent_settings.project },
        hold: this.runs.running.get(id)?.holds?.hold || null,
      } : null,
    });
  }

  /** A saved turn with what may have changed about it since. */
  shown(turn) {
    return this.undo.shown(this.reviews.shown(turn));
  }

  rename({ json: body }, id) {
    const title = deriveTitle(typeof body.title === "string" ? body.title : "");
    if (!title) return refuse(400, "invalid_request", "A chat needs a name.");
    this.store.save({ ...this.store.get(id), title, title_source: "user" });
    return success({ bookmark: bookmarkMeta(this.store.get(id)) });
  }

  pin({ json: body }, id) {
    if (typeof body.pinned !== "boolean") return refuse(422, "invalid_request");
    this.store.save({ ...this.store.get(id), pinned_at: body.pinned ? new Date().toISOString() : null });
    return success({ bookmark: bookmarkMeta(this.store.get(id)) });
  }

  create({ json: body }) {
    const chat = this.store.create({ title: typeof body.title === "string" ? body.title : "", temporary: body.temporary === true });
    return json(201, { status: "success", chat: chatMeta(chat) });
  }

  async remove(_request, id) {
    return success({ folder_kept: await this.deleteChat(id) });
  }

  /** Resolves to whether the chat's folder stayed because the user's files are in it. */
  async deleteChat(id) {
    await this.runs.release(id);
    const chat = this.store.get(id) || {};
    const { folder } = chat;
    // While the chat is still there: cut off in between, it is deleted once more and nothing is left behind.
    this.forgetSessions(folder, sessionsOf(chat));
    this.store.delete(id);
    this.undo.forget(id);
    return !removeEmptyWorkspace(folder);
  }

  /** Somebody opened the overview. What the plans say arrives as an ordinary state of the providers. */
  usage() {
    this.providers.askUsage();
    return success({});
  }

  async ask(asked) {
    const { json: body } = asked;
    const id = ID.test(body.chat_id) ? body.chat_id : "";
    const chat = this.store.get(id);
    if (!chat) return missing();
    const request = body.client_request_id;
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!REQUEST.test(request || "") || !question || question.length > QUESTION_CHARS) return refuse(422, "invalid_request");

    const earlier = this.store.findTurn(id, turnId(id, request));
    if (earlier) return this.repeat(chat, earlier, question, body.recover_only === true);
    if (body.recover_only === true) {
      return refuse(404, "answer_unavailable", "No saved answer is available for this request.", { recoverable: false });
    }

    const [, provider, model] = /^plan:(claude|chatgpt):(.+)$/.exec(body.model_id || "") || [];
    const effortId = body.reasoning_effort || "default";
    if (!provider || !validModel(model) || !(effortId === "default" || validEffort(effortId))) return refuse(422, "model_unavailable");
    const ids = Array.isArray(body.file_ids) ? body.file_ids : [];
    const files = ids.map((file) => this.store.file(id, file));
    if (ids.length > FILES || new Set(ids).size !== ids.length || files.includes(null)) return refuse(422, "invalid_request", "Invalid file IDs");
    // Signed in a moment ago, perhaps in a terminal: nobody has looked since.
    if (this.providers.refusal(provider, model) === "signed_out") {
      await this.providers.seen(provider);
      if (!this.store.get(id)) return missing();
      // The same question may have come once more meanwhile. From here on nothing waits until it has its turn.
      const meanwhile = this.store.findTurn(id, turnId(id, request));
      if (meanwhile) return this.repeat(this.store.get(id), meanwhile, question, false);
    }
    const refusal = this.runs.refusal(id, request) || this.providers.refusal(provider, model);
    if (refusal) return refuse(409, refusal, "", { recoverable: false });
    // Nothing waits between here and the start, so what is checked is what begins.
    const place = this.access.place(this.store.get(id), body.project);
    const { device, signed } = this.access.enter(asked, { access: place.access, folder: place.id, always: keyed(this.store.get(id)) });

    const live = this.runs.start(id, {
      place, device, signed,
      request, question, provider, model, label: this.providers.label(provider, model), files,
      effort: effortId === "default" ? "" : effortId, modelId: body.model_id, effortId,
      timezone: typeof body.timezone === "string" ? body.timezone : "", check: this.checks.read(body.check, provider),
    });
    return { status: 200, type: "text/event-stream", stream: live.follow() };
  }

  /** A question that is here already never starts a second time. */
  repeat(chat, turn, question, recover) {
    if (turn.question !== question) return refuse(409, "request_conflict", "Request identity conflicts with another turn", { recoverable: false });
    if (turn.status === "completed" || (recover && turn.status === "failed")) return json(200, finalFrame(chat, this.shown(turn)));
    if (turn.status === "failed") {
      return refuse(409, "answer_unavailable", "This run ended without a saved answer. Send a new message to try again.", {
        recoverable: false, recovery_state: "unavailable",
      });
    }
    return refuse(409, "request_running", "This request is still running.", { recoverable: true, recovery_state: "running" });
  }

  unreviewable(turn) {
    if (turn.status !== "completed" || !turn.assistant_response.trim()) return refuse(409, "answer_unavailable", "Only a finished answer can be checked.");
    return turn.assistant_response.length > REVIEWED_CHARS ? refuse(413, "too_large") : null;
  }

  /** consens' models read over an answer: the page sends them what this gives it, and brings back what they found. */
  checked({ json: body }, id, turnId) {
    const { request_id: request, review: given, code } = body;
    const ends = given !== undefined || code !== undefined;
    if (!REQUEST.test(request || "") || (given !== undefined && (!given || typeof given !== "object")) || ![undefined, "interrupted", "not_started"].includes(code)) return refuse(422, "invalid_request");
    const found = this.store.findTurn(id, turnId);
    if (!found) return refuse(404, "answer_unavailable", "Answer not found");
    const turn = this.reviews.shown(found);
    const ours = turn.agent_review?.request_id === request && turn.agent_review.source === "consens";
    if (ours && !(given && this.reviews.open(turn)) && turn.agent_review.status !== "running") return reviewed(turn);
    if (ends) {
      const ended = ours && this.reviews.finish(turn, given, code);
      return ended ? reviewed(ended) : refuse(409, "answer_unavailable", "This check does not belong to the answer.");
    }
    if (!ours && this.reviews.stands(turn, request)) return reviewed(turn);
    const closed = this.unreviewable(turn);
    if (closed) return closed;
    return reviewed(ours ? turn : this.reviews.begin(turn, request, { mend: body.findings_to_agent === true }), { request: reviewMaterial(turn, this.reviews.before(turn)) });
  }

  /** A plan reads over an answer. A review that runs or is there already is shown and never paid for again. */
  async review({ json: body }, id, turnId) {
    const request = body.client_request_id;
    const [, provider, model] = /^plan:(claude|chatgpt):(.+)$/.exec(body.model_id || "") || [];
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
    const refusal = this.reviews.refusal(turn, request) || this.providers.unready(turn.provider) || this.providers.refusal(provider, model);
    if (refusal) return refuse(409, refusal);
    const live = this.reviews.start(turn, {
      mend: body.findings_to_agent === true, own: ownWords(body.reviewer_instructions), request, provider, model, label: this.providers.label(provider, model), effort: effortId === "default" ? "" : effortId,
    });
    return { status: 200, type: "text/event-stream", stream: live.follow() };
  }

  follow({ query }, id) {
    const request = query.get("request_id") || "";
    const after = Number(query.get("after") || 0);
    if (!REQUEST.test(request) || !Number.isInteger(after) || after < 0) return refuse(422, "invalid_request");
    return json(200, this.live.read(id, request, after));
  }

  stop(_request, id, request) {
    if (!REQUEST.test(request)) return refuse(404, "not_running", "Request not found");
    if (this.runs.stop(id, request)) return json(200, { status: "stopping" });
    if (!this.store.findTurn(id, turnId(id, request))) this.runs.stopEarly(id, request);
    return json(200, { status: "not_running" });
  }

  async note(asked, id, request) {
    const { json: body } = asked;
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const note = body.note_id === undefined ? randomBytes(6).toString("hex") : body.note_id;
    if (!text) return refuse(422, "invalid_request", "Write a message first.");
    if (!REQUEST.test(request) || typeof note !== "string" || !NOTE.test(note)) return refuse(422, "invalid_request");
    if (text.length > NOTE_CHARS) return refuse(413, "too_large");
    const gone = () => refuse(409, "not_running", "This response is no longer running. Send your message as a new one.");
    if (this.runs.running.get(id)?.notes.size >= NOTES && !this.runs.knowsNote(id, request, note)) return gone();
    const { place } = this.runs.of(id).find((run) => run.request === request) || {};
    if (place && !this.access.enter(asked, { access: place.access, always: keyed(this.store.get(id)) }).signed) this.runs.unsigned(id);
    if (await this.runs.note(id, request, { id: note, text })) return json(200, { status: "added", id: note });
    // A repeat whose first delivery the finished answer already took in.
    const turn = this.store.findTurn(id, turnId(id, request));
    const read = turn?.agent_activity.some((item) => item.from_user && item.id.endsWith(`/note-${note}`));
    return read ? json(200, { status: "added", id: note }) : gone();
  }

  /** Both programs take a note at their next step; there is no way to make them faster without losing work. */
  hurry(_request, id, request, note) {
    return this.runs.knowsNote(id, request, note) ? json(200, { status: "now" })
      : refuse(409, "not_running", "This response is no longer running. Send your message as a new one.");
  }

  shownAccess({ query }) {
    const key = query.get("key") || "";
    const ways = (id) => Object.fromEntries(LEVELS.map((level) => [level, this.providers.commands(id, level) || "off"]));
    return json(200, this.access.shown(KEY.test(key) ? key : "", { claude: ways("claude"), chatgpt: ways("chatgpt") }));
  }

  /** What a person at the computer has to type where no window opens. */
  typed(command) {
    return this.terminal ? { command: `consens-connect ${command}` } : {};
  }

  askAccess({ json: { what } }) {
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

  /** Down only, and from anywhere: taking something away needs no proof. */
  lower({ json: { access } }, id) {
    if (!LEVELS.includes(access)) return refuse(422, "invalid_request");
    const project = publicProject(this.store.get(id));
    if (above(access, project.access)) throw new Refusal(409, "access_denied");
    if (access === "folder" && !project.id) throw new Refusal(409, "folder_needed", { project });
    this.runs.lower(id, access);
    return json(200, { project: publicProject(this.store.get(id)) });
  }

  decide(asked, id, request) {
    const { json: body } = asked;
    if (!REQUEST.test(request) || typeof body.id !== "string" || !ACTIONS.includes(body.action)) return refuse(422, "invalid_request");
    const hold = this.runs.running.get(id)?.holds?.hold;
    if (hold?.id === body.id && body.action !== "deny" && !this.access.enter(asked, { always: hold.proof }).signed) this.runs.unsigned(id);
    const wrong = this.runs.decide(id, request, body.id, body);
    if (wrong === "gone") return refuse(409, "not_running", "This response is no longer running.");
    if (wrong === "over") return refuse(409, "hold_over", "This question is over.");
    return wrong ? refuse(422, "invalid_request") : json(200, { status: "decided" });
  }

  changedLines(_request, id, turn, index) {
    const found = this.undo.diff(id, turn, Number(index));
    return found ? json(200, found) : refuse(404, "undo_unavailable", "These changes are not available any more.");
  }

  /** The folder a turn worked in, as it is known now. */
  folderOf(id, { agent_settings: { project } }) {
    return project?.id && project.access !== "own" ? this.access.path(project.id) : this.store.get(id).folder;
  }

  allowed({ agent_settings: { project } }) {
    const theirs = project?.id && project.access !== "own";
    return this.access.still({ access: theirs ? "folder" : "own", id: theirs ? project.id : "" });
  }

  /** Whether what was begun in this folder before a crash may be brought to its end. */
  mayTouch(folder, id, turnId) {
    const turn = this.store.get(id) && this.store.shown(() => this.store.findTurn(id, turnId));
    return Boolean(turn) && this.allowed(turn) && folder === this.folderOf(id, turn);
  }

  /** Puts an answer's changes back, or brings them back again. */
  takeBack(asked, id, turnId, way) {
    const found = this.store.findTurn(id, turnId);
    const turn = found && this.undo.shown(found);
    const { also = [] } = asked.json;
    const gone = () => refuse(409, "undo_unavailable", "These changes can no longer be taken back.");
    if (!turn?.changes || turn.status === "pending") return gone();
    // A folder taken away since is out of reach for this as well.
    if (!this.allowed(turn)) throw new Refusal(409, "access_denied");
    const { access } = turn.agent_settings.project || publicProject(null);
    const again = way === "redo";
    const record = this.undo.record(id, turnId);
    const place = record?.folder;
    if (!place || !turn.changes.undo) return gone();
    if (!Array.isArray(also) || !this.undo.names(record, also)) return refuse(422, "invalid_request");
    const wanted = again ? "ready" : "undone";
    if (!this.undo.here(record)) return gone();
    if (!record.intent && turn.changes.undo === wanted) return json(200, { changes: turn.changes });
    // Signed is for the folder the turn names, so nothing is written in any other.
    if (place !== this.folderOf(id, turn)) return gone();
    if (this.runs.worksIn(place) || this.undo.besides(place).length) return refuse(409, "busy");
    this.access.admit(asked, { access });
    let changes;
    try {
      changes = this.undo.apply(id, turnId, again, also);
    } catch (error) {
      if (error.code !== "undo_failed") throw error;
      this.keepChanges(id, found, error.changes);
      return refuse(409, "undo_failed", "Not everything could be taken back. Nothing is lost.", { changes: error.changes });
    }
    if (!changes) return gone();
    this.keepChanges(id, found, changes);
    return json(200, { changes });
  }

  /** The files have changed by now, so this must not fail. How they stand is in the record of `undo` as well. */
  keepChanges(id, turn, changes) {
    const error = this.store.keep(this.store.get(id), { ...turn, changes });
    if (error) this.log("save_failed", { chat: id, error: error.code || error.name });
  }

  files(_request, id) {
    return json(200, { files: this.store.files(id) });
  }

  /** The name comes as encodeURIComponent wrote it, because it travels in a header. */
  upload({ query, body }, id, fileId) {
    let given = query.get("name") || "";
    try {
      given = decodeURIComponent(given);
    } catch { /* a plain name with a percent sign in it */ }
    const name = given.split(/[\\/]/).at(-1).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || "Datei";
    if (!body.length) return refuse(422, "invalid_request", "This file is empty.");
    const known = this.store.file(id, fileId);
    if (known) return json(200, { file: known });
    const file = {
      id: fileId, name, title: "", mime: typeOf(name), size: body.length, status: "ready", created_at: new Date().toISOString(), kind: "upload",
    };
    this.store.saveFile(id, file, body);
    return json(200, { file });
  }

  download(_request, id, fileId) {
    const file = this.store.file(id, fileId);
    if (!file) return refuse(404, "file_not_found", "File not found");
    return { status: 200, type: file.mime, file: this.store.path(id, "files", fileId), length: file.size };
  }
}
