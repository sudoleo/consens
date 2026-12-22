/**
 * What the page may ask of this computer. Its own list of methods and paths:
 * whatever the server lets through, anything else is 404 here.
 */
import { randomBytes } from "node:crypto";

import { FAILURES, bookmarkMeta, chatMeta, finalFrame, publicReview, publicTurn, turnId } from "./frames.mjs";
import { noSpace } from "./paths.mjs";
import { validEffort, validModel } from "./policy.mjs";
import { REVIEWED_CHARS, reviewMaterial } from "./review.mjs";
import { ID, deriveTitle } from "./store.mjs";
import { MAX_FILE, removeEmptyWorkspace, typeOf } from "./workspace.mjs";

export const JSON_LIMIT = 1024 * 1024;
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
  constructor({ store, live, runs, reviews, providers, forgetSessions = () => {}, log = () => {} }) {
    Object.assign(this, { store, live, runs, reviews, providers, forgetSessions, log });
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
    ].map(([method, path, handler]) => ({ method, path: new RegExp(`^${path}$`), pattern: path, handler }));
  }

  /** The route for a request, or null. `bytes` is how much of a body it takes. */
  match(method, address) {
    const path = `/${String(address).replace(/^\//, "")}`;
    for (const route of this.routes) {
      const found = route.method === method && route.path.exec(path);
      if (found) return { ...route, params: found.slice(1), bytes: method === "PUT" ? MAX_FILE : method === "GET" ? 0 : JSON_LIMIT };
    }
    return null;
  }

  async handle({ route, query = {}, body = Buffer.alloc(0) }) {
    const [chat, ...rest] = route.params;
    const request = { query: new URLSearchParams(query && typeof query === "object" ? query : {}), body };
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
      chat_id: id, turns: turns.filter((turn) => turn.status !== "pending").map((turn) => publicTurn(this.reviews.shown(turn))), ...more,
      running: running ? {
        id: running.id, question: running.question, client_request_id: running.client_request_id, position: running.position,
        attachments: publicTurn(running).attachments || [],
        agent_settings: { selection: running.agent_settings.selection, file_ids: running.agent_settings.file_ids },
      } : null,
    });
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
    const { folder } = this.store.get(id) || {};
    this.store.delete(id);
    if (folder) this.forgetSessions(folder);
    return !removeEmptyWorkspace(folder);
  }

  /** Somebody opened the overview. What the plans say arrives as an ordinary state of the providers. */
  usage() {
    this.providers.askUsage();
    return success({});
  }

  async ask({ json: body }) {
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
      // The same request sent again while this one waited may be through by now.
      const meanwhile = this.store.findTurn(id, turnId(id, request));
      if (meanwhile) return this.repeat(chat, meanwhile, question, false);
    }
    const refusal = this.runs.refusal(id, request) || this.providers.refusal(provider, model);
    if (refusal) return refuse(409, refusal, "", { recoverable: false });

    const live = this.runs.start(id, {
      request, question, provider, model, label: this.providers.label(provider, model), files,
      effort: effortId === "default" ? "" : effortId, modelId: body.model_id, effortId,
      timezone: typeof body.timezone === "string" ? body.timezone : "",
    });
    return { status: 200, type: "text/event-stream", stream: live.follow() };
  }

  /** A question that is here already never starts a second time. */
  repeat(chat, turn, question, recover) {
    if (turn.question !== question) return refuse(409, "request_conflict", "Request identity conflicts with another turn", { recoverable: false });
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
    return reviewed(ours ? turn : this.reviews.begin(turn, request), { request: reviewMaterial(turn, this.reviews.before(turn)) });
  }

  /** The other plan reads over an answer. A review that runs or is there already is shown and never paid for again. */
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
    if (turn.provider === provider) return refuse(422, "model_unavailable");
    const refusal = this.reviews.refusal(id, request) || this.providers.unready(turn.provider) || this.providers.refusal(provider, model);
    if (refusal) return refuse(409, refusal);
    const live = this.reviews.start(id, turn, { request, provider, model, label: this.providers.label(provider, model), effort: effortId === "default" ? "" : effortId });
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

  async note({ json: body }, id, request) {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const note = body.note_id === undefined ? randomBytes(6).toString("hex") : body.note_id;
    if (!text) return refuse(422, "invalid_request", "Write a message first.");
    if (!REQUEST.test(request) || typeof note !== "string" || !NOTE.test(note)) return refuse(422, "invalid_request");
    if (text.length > NOTE_CHARS) return refuse(413, "too_large");
    const gone = () => refuse(409, "not_running", "This response is no longer running. Send your message as a new one.");
    if (this.runs.running.get(id)?.notes.size >= NOTES && !this.runs.knowsNote(id, request, note)) return gone();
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
