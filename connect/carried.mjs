/**
 * A conversation that goes on here and began somewhere else: at consens, or on
 * another of the person's computers. The page hands over what was said
 * (docs/connect.md "Ein Gespräch wechselt die Seite"), and it stands in front
 * of the first message, as in a branch (branch.mjs).
 *
 * It is what was said and nothing else: no steps, no reviews, nothing that is
 * allowed. No provider has seen it, so the first question brings it along
 * (runs.mjs `missed`), as the past of the chat and not as words of this app.
 *
 * Files that follow say as little as these words where they come from. Where the
 * person's browser vouches for the chat, they lie in front of an answer only
 * once a signed question has named their bytes (`vouch`).
 *
 * The turns keep the ids they had. So when the person goes back to a chat the
 * conversation was carried from, only what is new there is added to it.
 */
import { answerLabel, claudeName } from "./frames.mjs";
import { keyed } from "./access.mjs";
import { validModel } from "./policy.mjs";
import { plainText, sumOf } from "./proof.mjs";
import { planModel } from "./providers/catalog.mjs";
import { ID, deriveTitle } from "./store.mjs";
import { gistOf } from "./tasks.mjs";
import { fileName } from "./workspace.mjs";

/** More than that no model is told at once (instructions.mjs HISTORY_CHARS). */
export const MOST_TURNS = 100;
const TEXT_CHARS = 200_000;
const LISTED_QUESTION = 500;
const FILES = 10;
const SOURCES = 50;
const NAMES = 200;
const SOURCE = /^S\d{1,5}$/i;
const PLACE = /^[A-Za-z0-9_]{1,100}$/;
const REQUEST = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const no = (code) => { throw Object.assign(new Error(code), { code }); };

const record = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const words = (value) => (typeof value === "string" ? value.slice(0, TEXT_CHARS).toWellFormed() : "");
const short = (value, most) => plainText(typeof value === "string" ? value : "", most);
const moment = (value, otherwise) => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : otherwise);

function readSource(raw) {
  try {
    const url = new URL(raw?.url);
    // The words name a source by its id, and not every source came along.
    return ["http:", "https:"].includes(url.protocol) && url.href.length <= 2000 ? { ...(SOURCE.test(raw.id) ? { id: raw.id } : {}), url: url.href, title: short(raw.title, 300) } : null;
  } catch {
    return null;
  }
}

const list = (value, most) => (Array.isArray(value) ? value : []).slice(0, most).map((one) => short(one, 300)).filter(Boolean);

/** What of an answer's words names the computer it was written on: kept for the page that shares it (plan-share.js names). */
const readNames = (raw) => (record(raw) ? { reaches: raw.reaches !== false, folder: short(raw.folder, 300), devices: list(raw.devices, 20), users: list(raw.users, 20), roots: list(raw.roots, 20), files: list(raw.files, NAMES) } : null);

const readFile = (raw) => (record(raw) && ID.test(raw.id) ? { open: true, id: raw.id, name: short(raw.name, 200) || "file", mime: short(raw.mime, 100), size: Number.isSafeInteger(raw.size) && raw.size > 0 ? raw.size : 0 } : null);

/** One message with its answer as this program keeps its own, or null. */
function readTurn(raw, now) {
  if (!record(raw) || !ID.test(raw.id) || !["completed", "failed"].includes(raw.status)) return null;
  const question = words(raw.question);
  if (!question.trim()) return null;
  const model = typeof raw.model_id === "string" && validModel(planModel(raw.model_id).model || raw.model_id) ? raw.model_id : "";
  const settings = { model_id: model, label: short(raw.label, 80) };
  if ((!model || model.startsWith("plan:claude:")) && claudeName(raw.answered_model)) settings.answered_model = raw.answered_model;
  settings.label = answerLabel(settings);
  const attachments = (Array.isArray(raw.attachments) ? raw.attachments : []).slice(0, FILES).map(readFile).filter(Boolean);
  const sources = (Array.isArray(raw.sources) ? raw.sources : []).slice(0, SOURCES).map(readSource).filter(Boolean);
  const at = moment(raw.created_at, now), names = readNames(raw.place_names);
  return {
    schema_version: 1, id: raw.id, provider: planModel(model).provider || "consens", status: raw.status, brings: true, question, mode: "Agent", execution_mode: "agent",
    deep_search: false, selected_models: [model], consensus_model: model, created_at: at, updated_at: at, ...(raw.status === "completed" ? { completed_at: moment(raw.completed_at, at) } : { failed_at: at }),
    client_request_id: raw.id, assistant_response: words(raw.answer), agent_activity: [], agent_reasoning_truncated: false,
    agent_settings: { ...settings, reasoning_effort: "default", file_ids: attachments.map(({ id }) => id), selection: { model_id: model, reasoning_effort: "default" } },
    ...(attachments.length ? { attachments } : {}), ...(sources.length ? { sources } : {}),
    ...(Number.isInteger(raw.made_images) && raw.made_images > 0 && raw.made_images < 100 ? { made_images: raw.made_images } : {}), ...(names ? { place_names: names } : {}),
  };
}

/** What a request to carry says, or null. `after`: the last turn the person's page knows of the chat it goes back to. */
export function readCarried(body) {
  const { request, from, chat, after, turns } = body;
  if (!REQUEST.test(request || "") || !record(from) || !PLACE.test(from.chat || "") || !PLACE.test(from.entry || "")) return null;
  if ((chat === undefined) !== (after === undefined) || (chat !== undefined && !(ID.test(chat) && ID.test(after)))) return null;
  if (!Array.isArray(turns) || !turns.length || turns.length > MOST_TURNS) return null;
  const now = new Date().toISOString();
  const read = turns.map((turn) => readTurn(turn, now));
  if (read.includes(null) || new Set(read.map(({ id }) => id)).size !== read.length) return null;
  // Where the conversation went on: the page says so there, with the way back.
  // `more`: not all of it fitted, the beginning stands only there.
  Object.assign(read.at(-1), { carried: { chat: from.chat, entry: from.entry, ...(from.more === true ? { more: true } : {}) } });
  return { request, chat, after, coordinates: body.coordinates === true, isolated: body.isolated === true, turns: read, title: deriveTitle(typeof body.title === "string" ? body.title : ""), temporary: body.temporary === true };
}

/** Whether this file of a carried message stays a name: this chat takes only what the person's browser has vouched for (`vouch`). */
export const left = (chat, { open }) => Boolean(open) && (chat?.signed === true || keyed(chat));

export class Carried {
  constructor(runs) {
    Object.assign(this, { runs });
  }

  /** The same request once more, because its answer was lost on the way. */
  made(request) {
    return [...this.runs.store.chats.values()].find((chat) => chat.carried_by === request) || null;
  }

  /** `signed`: the person's own browser vouches for it, as for a message (access.mjs `enter`). `more`: what else the chat is from its beginning (opened.mjs). */
  begin({ request, title, temporary, turns, coordinates, isolated }, signed, more = {}) {
    const { store } = this.runs;
    const known = this.made(request);
    if (known) return known;
    const chat = store.create({ title, temporary });
    try {
      // `fresh`: nothing was asked here yet, so the first message still chooses the folder.
      return this.add(chat, turns, { ...more, autoOff: true, ...(coordinates ? { coordinates: true } : {}), ...(isolated ? { isolated: true } : {}), carried_by: request, fresh: true, signed });
    } catch (error) {
      store.delete(chat.id);
      throw error;
    }
  }

  /** Back in a chat it was carried from. Only where nothing has happened there since. */
  goOn(id, { after, turns, coordinates, isolated }, signed) {
    const { store, running } = this.runs;
    const chat = store.get(id);
    if (chat.turns.at(-1) === turns.at(-1).id) return chat;
    if (running.has(id) || chat.turns.at(-1) !== after || chat.temporary || chat.side_of || turns.some((turn) => chat.turns.includes(turn.id))) no("chat_moved_on");
    // It was to go on by itself with a question that has been answered since.
    this.runs.later?.drop(id);
    this.runs.fixer?.spoken(id, "moved");
    if (!chat.autoOff) this.runs.setAuto(id, false);
    return this.add(store.get(id), turns, { signed: signed && chat.signed === true, ...(coordinates ? { coordinates: true } : {}), ...(isolated ? { isolated: true } : {}) });
  }

  add(chat, turns, more) {
    const { store } = this.runs;
    turns.forEach((turn, index) => store.saveTurn({ ...turn, chat_id: chat.id, position: chat.turn_count + index + 1 }));
    const last = turns.at(-1);
    store.save({
      ...chat, archived_at: null, updated_at: new Date().toISOString(), ...more, turn_count: chat.turn_count + turns.length, turns: [...chat.turns, ...turns.map(({ id }) => id)],
      query: last.question.slice(0, LISTED_QUESTION).toWellFormed(), model_label: last.agent_settings.label, attachment_count: last.attachments?.length || 0,
      gist: last.status === "completed" ? gistOf(last.assistant_response) : "",
    });
    // Not from a message: the other pages have no other word of it.
    this.runs.tasks.listed(chat.id);
    return store.get(chat.id);
  }

  /** A file that came out of a carried answer, beside those the person attached. The model finds it as one of the chat's files (runs.mjs `lay`). */
  brought(chat, turnId, { id, name, mime, size }) {
    const { store } = this.runs;
    const turn = store.findTurn(chat, turnId);
    const known = turn.brought || [];
    if (!known.some((file) => file.id === id)) store.saveTurn({ ...turn, brought: [...known, { open: true, id, name, mime, size }] });
  }

  /**
   * `named`: what the person's browser says it sent, `{id: {name, sum}}`, under
   * the signature of this question. A file it does not name, or that is not
   * the one it means, stays `open`: a name in the conversation (runs.mjs `lay`).
   */
  vouch(chat, named) {
    const { store } = this.runs;
    const right = (file) => Object.hasOwn(named, file.id) && store.file(chat, file.id)?.name === fileName(String(named[file.id]?.name)) && sumOf(store.bytes(chat, file.id)) === named[file.id].sum;
    for (const turn of store.turnsAfter(chat, 0)) {
      const kept = Object.fromEntries(["attachments", "brought"].filter((key) => turn[key]?.some(({ open }) => open)).map((key) => [key, turn[key].map((file) => {
        if (!file.open || !right(file)) return file;
        const { open: _open, ...whole } = file;
        return whole;
      })]));
      if (Object.keys(kept).length) store.saveTurn({ ...turn, ...kept });
    }
  }

  /** Whether a file may still come for this answer: until something was asked after it. */
  takes(chat, turnId) {
    const { store } = this.runs;
    const turn = store.findTurn(chat, turnId);
    return Boolean(turn?.brings) && (turn.brought || []).length < FILES && store.turnsAfter(chat, turn.position).every(({ brings }) => brings);
  }
}
