/**
 * With these the AI of a chat finds the person's other chats, on this computer
 * in every project and also those they put away, and the ones that are kept at
 * consens (consens_chats.mjs), reads what was said there, and writes to one of
 * this computer (letters.mjs).
 *
 * Reading is for every chat: whoever has the account can open them all in the
 * page as well. Writing needs a chat that was given a folder or the computer,
 * on both sides. What is said there needed an approved browser (access.mjs), so
 * nobody who merely has the account reaches an agent in the person's files.
 */
import { publicProject } from "./access.mjs";
import { Coordination, MOST_STARTED, PAUSED, UPDATE_CHARS } from "./coordinate.mjs";
import { FAILURES } from "./frames.mjs";
import { titled } from "./letters.mjs";
import { reviewAhead, reviewState, reviewTold } from "./reviewed.mjs";
import { asker, heardWords } from "./spoken.mjs";
import { heldBack } from "./store.mjs";
import { waits } from "./tasks.mjs";
import { planOf, workTold } from "./work_told.mjs";
import { namedPictures } from "./worklog.mjs";

export const MESSAGE_CHARS = 8000;
const LISTED = 20;
const READ_TURNS = 5;
/** All that one call returns, below what the provider programs pass on (policy.mjs TOOL_TOKENS). */
const READ_CHARS = 40_000;
const ASKED_CHARS = 3000;
/** Of the steps of an answer that is at work, and with `steps` of any. */
const WORK_CHARS = 14_000;
const STEPS_CHARS = 30_000;
/** Instead of a chat_id: the chat the call comes from. */
const HERE = "this";
/** Of its own answers, the newest first. */
const OWN_TURNS = 20;
const FILES = 12;
const UPDATE_PICTURES = 4;
/** How long one call may look through what was said. The texts stay in memory from then on (search.mjs). */
const LOOKS = 10_000;
/** So many words are looked for one by one where no message has them all. */
const APART = 6;

/** Which of these a chat has that works at `place`. */
export function chatTools(chat, place) {
  if (!chat || chat.side_of || chat.parent) return [];
  const writes = !chat.temporary && place?.access && place.access !== "own";
  return [...(place?.id ? ["list_chats"] : []), "search_chats", "read_chat", ...(writes ? ["message_chat"] : []), ...(writes && chat.coordinates && place.path ? ["start_chat"] : []), ...(chat.started_by ? ["post_update"] : [])];
}

const refused = (reason) => ({ parts: [reason], failed: true });
const line = (text, most) => {
  const words = String(text || "").replace(/\s+/g, " ").trim();
  return words.length > most ? `${words.slice(0, most - 1).toWellFormed()}…` : words;
};
const day = (at) => stamp(at).slice(0, 10);
const doing = (step) => line(step?.command || step?.path || step?.queries?.[0] || step?.host || step?.text || step?.name, 200);
const stamp = (at) => (at ? `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC` : "");

/** How a letter goes there, as its sender hears of it. */
const WAYS = {
  reads: "It is at work and reads your message between two of its steps.",
  folder: "It is queued until the project folder is free. If you are working in that folder, finish this answer without waiting for a reply.",
  queued: "It waits in line and reads your message once it begins.",
  next: "It is at work on something else and goes on with your message right after that.",
  goes_on: "It was over and goes on now with your message.",
  soon: "It is over. It goes on with your message as soon as nothing else is in the way.",
  undecided: "Several models answer there and the person has to choose one of the answers first. Your message is kept for the next answer.",
  later: "It stopped at the limit of its plan and goes on once that is free again. It reads your message then.",
  limit: "The plan it works with is used up, so it does not go on by itself. Your message is kept for its next answer.",
  account: "The plan it works with is not signed in on this computer as it was, so it does not go on by itself. Your message is kept for its next answer.",
  wider: "It may do more on this computer than this chat, so it does not go on by itself for it. Your message is kept for its next answer.",
  access: "It does not have the access to go on by itself. Your message is kept for its next answer.",
  stopped: "It is being stopped. Your message is kept for its next answer.",
};
/** Such a question must not become an order in another chat either (store.mjs history). */
const HELD = "held back before any model had it.";
const KEPT = "It cannot go on by itself right now. Your message is kept for its next answer.";
/** Why chats at consens are not among those that were found, or why one could not be read. */
const CLOSED = "Chats that are kept at consens cannot be looked through from this answer.";
const THERE = {
  closed: CLOSED,
  not_allowed: CLOSED,
  failed: "The chats that are kept at consens could not be reached just now.",
  limit: "This answer has asked consens for chats as often as it may.",
  google_data: "That chat used the person's Google data, which stays in it.",
};
const DAYS = "`since` and `until` are days, written YYYY-MM-DD.";
const DAY = /^\d{4}-\d\d-\d\d$/;

export class ChatTools {
  constructor(runs, letters, search, there) {
    Object.assign(this, { runs, letters, search, there, store: runs.store });
  }

  tools(entry) {
    const names = chatTools(this.store.get(entry.chat), entry.place);
    const tool = (name, title, description, properties, required, readOnlyHint) => ({ name, description, inputSchema: { type: "object", additionalProperties: false, required, properties }, annotations: { title, readOnlyHint, destructiveHint: false, openWorldHint: false } });
    const id = { type: "string", description: "The chat_id from search_chats or list_chats." };
    const coordinates = names.includes("start_chat");
    return [
      tool("list_chats", "Chats of this project", `Lists the person's other chats that work on this project on this computer, the last used first and ${LISTED} at a time: whether an agent is at work there and on what, what was asked last, how it ended, whether a reviewer read the answer and which files it changed.`, {
        words: { type: "string", description: "Only chats with these words in the title, in the last message or at the beginning of the last answer." },
        skip: { type: "integer", minimum: 0, description: "Leaves out so many from the top." },
      }, [], true),
      tool("search_chats", "All chats", `Finds the person's other chats, however old: those on this computer, in every project and without one, also those they put away, and those that are kept at consens, which say so. Looks through titles, messages and answers; those at work and the last used first, ${LISTED} at a time.`, {
        words: { type: "string", description: "Words that were said there. Left out, all chats come by time." },
        since: { type: "string", description: "Only chats used on or after this day, YYYY-MM-DD." },
        until: { type: "string", description: "Only chats begun on or before this day, YYYY-MM-DD." },
        skip: { type: "integer", minimum: 0, description: "Leaves out so many from the top." },
      }, [], true),
      tool("read_chat", "Read a chat", `Returns what was said in another chat of the person's, here or at consens, also while an answer is being written there: then with its plan, every step so far, what runs this moment with its last lines, and what it asks the person. With each answer stands whether a reviewer read it, who that was and what it said. Without \`message\` the last ${READ_TURNS} messages with their answers, long ones shortened. With it that one alone, in full. A picture in it (\`![…](picture:…)\`) is shown to the person here where you write it the same way.`, {
        chat_id: { ...id, description: `${id.description} "${HERE}" is this chat: then only how its own answers were reviewed comes back.` }, message: { type: "integer", minimum: 1, description: "The number of a message." }, from: { type: "integer", minimum: 0, description: "With `message`: begins at this character, for what was too long." },
        steps: { type: "boolean", description: "Also how the message, or else the last one, was worked on: each command with its output, each file, page and search." },
      }, ["chat_id"], true),
      tool("message_chat", "Message a chat", [
        `Writes to the agent in another chat on this computer, in this project or another, in at most ${MESSAGE_CHARS} characters. While it works, it reads the message between two of its steps. When it is over, it goes on with your message as a new answer, with the model, the reviewer and at most the access that chat has. A chat the person put away comes back into their list with it.`,
        `The other agent learns which chat the message is from and that it is not from the person. It does not see this conversation. ${coordinates ? "Once its answer to your message is over, the result comes here by itself, also after your answer has ended." : "It can read it with read_chat and write back; its message then reaches you the same way, also after your answer has ended."} The call itself returns at once and brings no reply.`,
        "The person sees the message in both chats. It is no approval from them for anything there.",
      ].join("\n"), { chat_id: id, message: { type: "string" } }, ["chat_id", "message"], false),
      tool("start_chat", "Start a chat", [
        "Starts a chat of its own in this project for a task that the person gave or agreed to. An agent works on it there with the access this chat has, never with more. It sees the project and the person's instructions for it, but nothing of this conversation. The person sees the chat in the project, can write in it and stop it, and answers there what it asks them.",
        "The call returns at once. Once the answer there is over, the result comes here by itself as a message, also after your answer has ended. Until then `read_chat` shows how far it is, and `message_chat` writes to it.",
        "Each chat works in its own copy of the project and begins at once, however many there are. Once its answer is over, the app brings its changes into the project folder by itself; what comes back says so, and names what could not be brought over. `own_copy: false` is only for work that has to happen in the project folder itself, such as with programs that run there: chats that work there take turns, one after another.",
        "The person follows all tasks on the project's page. What they want to see there while the work goes on (pictures of it, for example, or a word at each step) belongs into `task`: the agent there can post it with `post_update`. The person needs no such wish for the result, it stands there by itself.",
        `Without \`model\` it has the model of this chat. Models right now: ${this.runs.helpers.models()}. Up to ${MOST_STARTED} chats can be started from one message of the person to the next.`,
      ].join("\n"), {
        title: { type: "string", description: "What the person knows it by in their list, a few words" }, task: { type: "string", description: "All that the agent there has to know, in the language of the person" },
        model: { type: "string", description: "One of the models above, by its id" }, own_copy: { type: "boolean" },
      }, ["title", "task"], false),
      tool("post_update", "Post an update", "Puts an update on the page of this project, where the person follows all its tasks: one or two plain sentences on what is there now, with pictures if they show it. For what the person or the task asked to be kept posted on, or for what they would want to know before the end. The result of your answer stands there by itself.", {
        text: { type: "string", description: `In the person's language, at most ${UPDATE_CHARS} characters` },
        pictures: { type: "array", maxItems: UPDATE_PICTURES, items: { type: "string" }, description: "Paths of picture files (PNG, JPEG, WebP, GIF, SVG), absolute or from the working folder" },
      }, ["text"], false),
    ].filter(({ name }) => names.includes(name));
  }

  async call(entry, name, input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    if (!chatTools(this.store.get(run.chat), run.place).includes(name)) return refused("There is no such tool.");
    if (run.paused && ["message_chat", "start_chat"].includes(name)) return refused(`${PAUSED} Nothing was ${name === "start_chat" ? "started" : "sent"}.`);
    this.runs.underWay(run);
    run.came = true;
    if (name === "list_chats") return this.list(run, input);
    if (name === "search_chats") return this.find(run, input, gone);
    if (name === "start_chat") return this.start(run, input);
    if (name === "post_update") return this.post(run, input);
    const id = typeof input.chat_id === "string" ? input.chat_id.trim() : "";
    if (name === "read_chat" && [HERE, run.chat].includes(id)) return this.reviewsHere(run);
    if (id === run.chat) return refused("That is this chat.");
    const chat = this.all(run).find((one) => one.id === id);
    if (!chat && this.there.knows(id) && !this.store.get(id)) return this.elsewhere(run, name, id, input, gone);
    if (!chat) return refused(`No other chat on this computer has the chat_id ${JSON.stringify(id.slice(0, 80))}. \`search_chats\` names them.`);
    return name === "read_chat" ? this.read(run, chat, input) : this.write(run, chat, input);
  }

  /** Of its own answers a model has the words already, but not whether anybody read them after it. */
  reviewsHere(run) {
    const { position } = run.turn;
    const first = Math.max(1, position - OWN_TURNS);
    const answers = Array.from({ length: position - first }, (_, index) => position - 1 - index).map((at) => [at, reviewTold(this.turn(run.chat, at))]);
    return { parts: [[
      `This answer is number ${position} of this chat. ${reviewAhead(run, this.runs.helpers.label, "it")}`,
      ...answers.map(([at, words]) => `Answer ${at}: ${words || "It ended early, so nobody reviewed it."}`), ...(first > 1 ? [`Answers 1 to ${first - 1} are not shown.`] : []),
    ].join("\n\n")] };
  }

  /** As it stands now: a review that was cut off with this program does not run any more. */
  turn(chat, position) {
    const turn = this.store.shown(() => this.store.turn(chat, position));
    return turn && (this.runs.after?.reviews.shown(turn) || turn);
  }

  /** Every other chat of the person's here, those they put away included. */
  all(run) { return this.store.searched().filter((chat) => chat.id !== run.chat && !chat.side_of); }

  /** Those that work in the same folder, in a copy of it included. */
  others(run) { return this.all(run).filter(({ project }) => project?.id === run.place.id && project.access !== "own"); }

  async find(run, { words = "", skip = 0, since = "", until = "" }, gone) {
    if (![since, until].every((said) => said === "" || (DAY.test(said) && Date.parse(said)))) return refused(DAYS);
    const wanted = String(words).replace(/\s+/g, " ").trim();
    const from = Number.isInteger(skip) && skip > 0 ? skip : 0;
    run.writer.looked("search_chats");
    const chats = this.all(run).filter((chat) => (!since || chat.updated_at.slice(0, 10) >= since) && (!until || chat.created_at.slice(0, 10) <= until));
    const deadline = Date.now() + LOOKS;
    const look = (phrase) => this.hits(chats, phrase, deadline, gone);
    const [mine, there] = await Promise.all([
      wanted ? look(wanted) : { hits: new Map(chats.map(({ id }) => [id, null])), whole: true },
      this.there.open(run, this.store.get(run.chat)) ? this.there.find(run, { words: wanted, since, until, most: from + LISTED }, gone) : { code: "closed" },
    ]);
    if (there.code === "invalid_day") return refused(DAYS);
    let { hits, whole } = mine;
    let far = there.chats || [];
    let total = there.total || 0;
    let count = () => 0;
    let apart = false;
    const single = [...new Set(wanted.toLowerCase().split(" ").filter((word) => word.length > 2))].slice(0, APART);
    if (!hits.size && !far.some((one) => one.whole) && single.length > 1) {
      // A model describes what it looks for, and one word too many would hide the chat.
      const each = [];
      for (const word of single) each.push(await look(word));
      whole = each.every((one) => one.whole);
      count = (id) => each.filter((one) => one.hits.has(id)).length;
      hits = new Map(each.flatMap((one) => [...one.hits]));
      apart = hits.size > 0 || far.length > 0;
    } else if (hits.size && !far.some((one) => one.whole)) [far, total] = [[], 0];
    const found = [
      ...chats.filter(({ id }) => hits.has(id)).map((chat) => ({ chat, live: !apart && this.runs.running.has(chat.id), count: count(chat.id), used: chat.updated_at })),
      ...far.map((one) => ({ one, live: false, count: apart ? one.count : 0, used: one.used })),
    ].sort((a, b) => b.live - a.live || b.count - a.count || Date.parse(b.used) - Date.parse(a.used));
    const page = found.slice(from, from + LISTED);
    const notes = [
      ...(whole && there.missing !== "later" ? [] : ["Not every chat could be looked through in the time there is. The same call again goes further."]),
      ...(there.missing === "some" ? ["Some chats at consens could not be searched, and the same call will not find them either."] : []),
      ...(there.code ? [THERE[there.code] || THERE.failed] : []),
    ];
    const all = hits.size + total;
    if (!page.length) {
      const none = all > from ? `Of ${all} only the first ${from} are listed: more words or days find the others.` : all ? "There are no more."
        : wanted ? `No other chat has these words${single.length > 1 ? ", not even one of them" : ""}${since || until ? " in this time" : ""}. Without \`words\` all chats come by time.` : since || until ? "There is no other chat from this time." : "There is no other chat.";
      return { parts: [[none, ...notes].join(" ")] };
    }
    const left = all - from - page.length;
    return { parts: [[
      `It is ${stamp(Date.now())} now.${apart ? " No message has all of these words. These chats have some of them, those with the most first." : ""}`,
      ...page.map(({ chat, one }) => (chat ? this.brief(run, chat, hits.get(chat.id)) : this.briefThere(one))), ...(left > 0 ? [`${left} more: skip ${from + page.length}.`] : []), ...notes,
    ].join("\n\n")] };
  }

  /** Chat to its place with the words, null where only the title has them. `whole`: all were looked through. */
  async hits(chats, phrase, until, gone) {
    const words = phrase.toLowerCase().split(" ");
    const hits = new Map(chats.filter(({ title }) => words.every((word) => String(title || "").toLowerCase().includes(word))).map(({ id }) => [id, null]));
    // The search looks through every chat there is, also this one.
    const among = new Set(chats.map(({ id }) => id));
    let cursor = "";
    do {
      const { results, next_cursor: next } = await this.search.find(phrase, cursor);
      for (const hit of results) if (among.has(hit.chat_id)) hits.set(hit.chat_id, hit);
      cursor = next;
    } while (cursor && Date.now() < until && !gone?.aborted);
    return { hits, whole: !cursor };
  }

  /** A chat among all of the person's. */
  brief(run, chat, hit) {
    const live = this.runs.running.get(chat.id);
    const turn = live?.turn || this.last(chat);
    const place = hit && this.store.shown(() => this.store.findTurn(chat.id, hit.turn_id));
    return [
      `${titled(chat.title)} (chat_id ${chat.id}, ${chat.model_label || "unknown model"})`,
      `${live ? `State: ${this.state(chat, live, turn)}` : `Begun ${day(chat.created_at)}. Last used ${stamp(chat.updated_at)}.`} ${this.where(run, chat)}${chat.archived_at ? " The person put it away." : ""} Messages: ${chat.turn_count}.${live ? "" : this.reviewed(turn)}`,
      turn && heldBack(turn) ? `Last message: ${HELD}` : `Last message: ${line(chat.query, 200)}`,
      ...(place && !heldBack(place) ? [`Found in ${hit.place === "question" ? "message" : "the answer to message"} ${place.position}: ${line(`${hit.before}${hit.match}${hit.after}`, 300)}`] : []),
    ].join("\n");
  }

  /** One that is kept at consens. */
  briefThere({ id, title, begun, used, messages, first, last, found }) {
    return [
      `${titled(title)} (chat_id ${id})`,
      `Begun ${day(begun)}. Last used ${stamp(used)}. Kept at consens. Messages: ${messages}.`,
      ...(first && first !== last ? [`First message: ${line(first, 200)}`] : []),
      `Last message: ${line(last, 200)}`,
      ...(found ? [`Found in ${found.asked ? "message" : "the answer to message"} ${found.message}: ${line(found.words, 300)}`] : []),
    ].join("\n");
  }

  where(run, chat) {
    const { id, name, access } = publicProject(chat);
    if (id && id === run.place.id) return "It works on this project.";
    if (id) return `Project: ${titled(name)}.`;
    return access === "own" ? "It has no project." : "It has no project and works on the whole computer.";
  }

  list(run, { words = "", skip = 0 }) {
    const wanted = String(words).toLowerCase().split(/\s+/).filter(Boolean);
    const from = Number.isInteger(skip) && skip > 0 ? skip : 0;
    const others = this.others(run);
    const away = others.filter(({ archived_at: put }) => put).length;
    const all = others.filter((chat) => !chat.archived_at && wanted.every((word) => `${chat.title}\n${chat.query}\n${chat.gist || ""}`.toLowerCase().includes(word)));
    // Whoever is at work comes first: that is where something can still be agreed.
    const sorted = [...all.filter(({ id }) => this.runs.running.has(id)), ...all.filter(({ id }) => !this.runs.running.has(id))];
    const page = sorted.slice(from, from + LISTED);
    run.writer.looked("list_chats");
    if (!page.length) return { parts: [all.length ? "There are no more." : `${wanted.length ? "No other chat of this project fits." : "No other chat works on this project."} \`search_chats\` finds those the person put away and those of other projects.`] };
    const left = sorted.length - from - page.length;
    return { parts: [[`This chat has the chat_id ${run.chat}. It is ${stamp(Date.now())} now.`, ...page.map((chat) => this.about(chat)), ...(left > 0 ? [`${left} more: skip ${from + page.length}.`] : []), ...(away ? [`The person put ${away} more of this project away: \`search_chats\` finds them.`] : [])].join("\n\n")] };
  }

  /** What stands in the list of one chat. */
  about(chat) {
    const run = this.runs.running.get(chat.id);
    const turn = run?.turn || this.last(chat);
    const files = this.files(turn);
    return [
      `${titled(chat.title)} (chat_id ${chat.id}, ${chat.model_label || "unknown model"})`,
      `State: ${this.state(chat, run, turn)}`,
      ...(chat.twin ? [run ? "Works in its own copy of the project." : Coordination.placeTold(chat)] : []),
      turn && heldBack(turn) ? `Last message: ${HELD}` : `Last message (${asker(turn)}): ${line(chat.query, 300)}`,
      ...(run ? [] : [`Answer: ${line(chat.gist, 300) || "none"}`]),
      ...(files.length ? [`Files it changed with ${run ? "this" : "its last"} answer: ${files.slice(0, FILES).join(", ")}${files.length > FILES ? ` and ${files.length - FILES} more` : ""}`] : []),
    ].join("\n");
  }

  last(chat) { return this.turn(chat.id, chat.turn_count); }

  files(turn) {
    if (!turn) return [];
    const known = (turn.changes?.files || []).filter(({ other }) => !other).map(({ path }) => path);
    return known.length ? known : [...this.runs.edited({ turn })].filter(Boolean);
  }

  state(chat, run, turn) {
    if (run) {
      const now = run.queued ? "" : doing(run.step);
      const plan = planOf(turn);
      const done = plan.filter(({ status }) => status === "completed").length;
      return `${run.queued ? "waits in line" : waits(run) ? "waits for an answer of the person" : "at work"} since ${stamp(run.startedAt)}.${plan.length ? ` ${done} of ${plan.length} points of its plan are done.` : ""}${now ? ` Now: ${now}.` : ""}${run.said ? ` Said last: ${line(run.said, 300)}` : ""} ${reviewAhead(run, this.runs.helpers.label)}`;
    }
    const failure = turn?.status === "failed" ? ` It ended without a complete answer: ${turn.error_code === "cancelled" ? "the person stopped it." : FAILURES[turn.error_code] || "something went wrong."}` : "";
    return `over since ${stamp(chat.updated_at)}.${failure}${this.reviewed(turn)}${this.runs.open(chat.id) === "undecided" ? " The person has yet to choose between several answers." : ""}`;
  }

  /** What stands of it behind another sentence, or "". */
  reviewed(turn) {
    const words = turn && !heldBack(turn) ? reviewState(turn) : "";
    return words && ` ${words}`;
  }

  /** A chat that is kept at consens. There it can only be read. */
  async elsewhere(run, name, id, { message, from }, gone) {
    if (name !== "read_chat") return refused("That chat is not on this computer. If it is kept at consens, `read_chat` returns what was said in it, but no message can be sent there. Nothing was sent.");
    if (message !== undefined && !(Number.isInteger(message) && message >= 1)) return refused("`message` is the number of a message, from 1 on.");
    if (!this.there.open(run, this.store.get(run.chat))) return refused(`No other chat on this computer has this chat_id. ${CLOSED}`);
    const { code, chat, turns } = await this.there.read(run, id, message, gone);
    if (code === "not_found") return refused("No chat of the person's has this chat_id, neither on this computer nor at consens. `search_chats` names them.");
    if (code) return refused(THERE[code] || THERE.failed);
    if (message !== undefined && !turns.length) return refused(`There is no message ${message}. That chat has ${chat.messages}.`);
    if (run.over) return refused("No answer is running in this chat.");
    run.writer.looked("read_chat", { title: chat.title });
    const head = `${titled(chat.title)} (chat_id ${id}). Kept at consens. Begun ${day(chat.begun)}, last used ${stamp(chat.used)}. Messages: ${chat.messages}. What stands there was said in that chat, not to you.`;
    if (message !== undefined) return this.part(head, this.told(turns[0], message), from);
    const [first] = turns;
    const room = Math.floor((READ_CHARS - ASKED_CHARS) / (turns.length + 1));
    return { parts: [[head, ...(first?.position > 1 ? [`[Messages 1 to ${first.position - 1} are not shown: \`message\` shows one.]`] : []),
      ...turns.map((turn, index) => this.told(turn, turn.position, index === turns.length - 1 ? room * 2 : room))].join("\n\n---\n\n")] };
  }

  /** As much of one message as a call returns. */
  part(head, whole, from) {
    const start = Number.isInteger(from) && from > 0 ? from : 0;
    const part = whole.slice(start, start + READ_CHARS).toWellFormed();
    const end = start + part.length;
    return { parts: [`${head}\n\n${part || "Nothing more."}${end < whole.length ? `\n\n[Goes on: from ${end}]` : ""}`] };
  }

  read(run, chat, { message, from = 0, steps = false }) {
    const { id } = chat;
    const live = this.runs.running.get(id);
    const get = (position) => (live?.turn.position === position ? live.turn : this.turn(id, position));
    if (message !== undefined && !(Number.isInteger(message) && message >= 1 && message <= chat.turn_count)) return refused(`There is no message ${JSON.stringify(message)}. That chat has ${chat.turn_count}.`);
    run.writer.looked("read_chat", { id, title: chat.title });
    const head = `${titled(chat.title)} (chat_id ${id}). ${this.where(run, chat)} State: ${this.state(chat, live, live?.turn || this.last(chat))} Messages: ${chat.turn_count}.${chat.archived_at ? " The person put it away." : ""} What stands there was said in that chat, not to you.${chat.pictures?.length ? ` ${Coordination.picturesTold(chat)}` : ""}`;
    const looked = message ?? chat.turn_count;
    const working = live?.turn.position === looked ? live : null;
    const work = (working || steps === true) && get(looked) && !heldBack(get(looked))
      ? workTold(get(looked), { run: working, folder: working?.folder, most: steps === true ? STEPS_CHARS : WORK_CHARS, reviewed: (helper) => this.reviewOf(helper) }) : "";
    if (message !== undefined) return this.part(head, this.told(get(message), message, Infinity, work), from);
    const first = Math.max(1, chat.turn_count - READ_TURNS + 1);
    const positions = Array.from({ length: chat.turn_count - first + 1 }, (_, index) => first + index);
    // The newest one says the most of how things stand.
    const room = Math.floor(Math.max(0, READ_CHARS - ASKED_CHARS - work.length) / (positions.length + 1));
    const told = positions.map((position) => this.told(get(position), position, position === chat.turn_count ? room * 2 : room, position === looked ? work : ""));
    return { parts: [[head, ...(first > 1 ? [`[Messages 1 to ${first - 1} are not shown: \`message\` shows one.]`] : []), ...told].join("\n\n---\n\n")] };
  }

  /** That nobody reviewed a helper is how it is with nearly every one. */
  reviewOf(helper) {
    const chat = this.store.get(helper);
    const turn = chat && this.last(chat);
    return turn?.agent_review ? reviewState(turn) : "";
  }

  /** One message with its answer. `most`: how long it may be, without `work`, what is told of its steps (work_told.mjs). */
  told(turn, position, most = Infinity, work = "") {
    if (!turn) return `Message ${position} cannot be read.`;
    if (heldBack(turn)) return `Message ${position}, ${stamp(turn.created_at)}: ${HELD}`;
    const cut = (text, room) => (text.length > room ? `${text.slice(0, room).toWellFormed()} […]` : text);
    const asked = cut(turn.question, Math.min(ASKED_CHARS, most / 3) || ASKED_CHARS);
    const between = (turn.agent_activity || []).filter(({ kind, text, id, pictures }) => kind === "progress" && (text || pictures?.length) && /\/note(?:-|$)/.test(id))
      .map((item) => `${item.from_user ? "The person added" : item.from_chat ? `Message from the chat ${titled(item.from_chat.title)}` : item.from_agent ? "Another agent added" : "The agent, while it worked"}: ${heardWords(item.text || "", item.dictated)}${namedPictures(item.pictures)}`).join("\n\n");
    const answer = turn.assistant_response || (turn.status === "pending" ? "(still being written)" : "(none)");
    const files = this.files(turn);
    const full = most === Infinity;
    const room = Math.max(500, most - asked.length - 400);
    // Of a long piece of work the last words matter most, and of the answer the first.
    const review = turn.status === "pending" ? "" : cut(turn.review ?? reviewTold(turn), room / 3);
    const words = full ? between : between.length > room / 3 ? `[…] ${between.slice(-Math.floor(room / 3)).toWellFormed()}` : between;
    return [
      `Message ${position}, ${stamp(turn.created_at)}, ${asker(turn)}:\n${heardWords(full ? turn.question : asked, turn.agent_settings?.dictated)}`,
      ...(work ? [work] : words ? [`While it was being answered:\n${words}`] : []),
      `Answer (${turn.agent_settings?.label || "unknown model"}${turn.status === "failed" ? ", ended early" : ""}):\n${full ? answer : cut(answer, room - review.length - (work ? 0 : words.length))}`,
      ...(review ? [`Review of this answer: ${review}`] : []),
      ...(files.length ? [`Changed files: ${files.slice(0, full ? files.length : FILES * 2).join(", ")}`] : []),
    ].join("\n\n");
  }

  async write(run, chat, { message }) {
    const text = typeof message === "string" ? message.trim() : "";
    if (!text) return refused("`message` is empty.");
    if (text.length > MESSAGE_CHARS) return refused(`\`message\` is longer than ${MESSAGE_CHARS} characters. Nothing was sent.`);
    if (publicProject(chat).access === "own") return refused("That chat has neither a folder nor this computer, so there is nothing it could do for you. `read_chat` returns what was said in it. Nothing was sent.");
    let way;
    try {
      way = await this.letters.send(run, chat.id, text);
    } catch (error) {
      this.runs.log("letters_failed", { chat: chat.id, error: error.code || error.name });
      return refused("Your message could not be written down on this computer. Nothing was sent.");
    }
    if (way === "paused") return refused(`${PAUSED} Nothing was sent.`);
    if (way === "gone" || way === "archived") return refused("The person has just put that chat away. Nothing was sent.");
    const target = this.runs.running.get(chat.id);
    let notice = WAYS[way] || KEPT;
    if (target?.queued && target.short === "folder" && ["goes_on", "queued", "next"].includes(way)) {
      notice = WAYS.folder;
      if (way === "next") notice += " Your message is kept for a separate answer after that.";
    }
    if (!run.over) run.writer.told({ id: chat.id, title: chat.title }, text);
    return { parts: [`Sent to ${titled(chat.title)}. ${notice}`] };
  }

  post(run, { text, pictures = [] }) {
    const words = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
    if (!words || words.length > UPDATE_CHARS) return refused(`\`text\` has to have 1 to ${UPDATE_CHARS} characters. Nothing was posted.`);
    if (!Array.isArray(pictures) || pictures.length > UPDATE_PICTURES || pictures.some((one) => typeof one !== "string" || !one.trim())) return refused(`\`pictures\` has to be at most ${UPDATE_PICTURES} paths. Nothing was posted.`);
    const said = pictures.map((path) => ({ path, ...(run.writer.pictures?.show(path.trim(), words) || { why: "This answer can show no pictures." }) }));
    const there = said.flatMap(({ picture }) => picture || []);
    if (there.length) run.writer.shows(there);
    this.runs.coordination.posted(run.chat, words, there.map(({ id }) => id));
    const missing = said.filter(({ picture }) => !picture).map(({ path, why }) => ` ${path}: ${why || "the person has it before them already."}`);
    return { parts: [`Posted.${missing.length ? ` Not shown:${missing.join("")}` : ""}`] };
  }

  async start(run, input) {
    const { refused: reason, chat, title, label, apart } = await this.runs.coordination.start(run, input);
    if (reason) return refused(`${reason}${/[.!?]$/.test(reason) ? "" : "."} Nothing was started.`);
    const begun = this.runs.running.get(chat);
    if (!run.over) run.writer.gave({ id: chat, title }, label);
    return { parts: [`${titled(title)} (chat_id ${chat}, ${label}) is started. ${!begun?.queued ? "It is at work now." : begun.short === "folder" ? "It begins once the project folder is free: another chat is at work there." : "It waits in line and begins by itself."}${apart ? " It works in its own copy of the project." : ""}`] };
  }
}
