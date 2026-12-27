/**
 * With these the AI of a chat sees the other chats of its project, reads what
 * was said there, and writes to one of them (letters.mjs).
 *
 * Only a chat that works in one of the person's folders has them, and only for
 * the chats of the same folder, a copy of it included. Whatever is said there
 * needed an approved browser (access.mjs), so nobody who merely has the account
 * reaches an agent in the person's files this way.
 */
import { FAILURES } from "./frames.mjs";
import { titled } from "./letters.mjs";
import { asker } from "./spoken.mjs";
import { heldBack } from "./store.mjs";
import { waits } from "./tasks.mjs";

export const MESSAGE_CHARS = 8000;
const LISTED = 20;
const READ_TURNS = 5;
/** All that one call returns, below what the provider programs pass on (policy.mjs TOOL_TOKENS). */
const READ_CHARS = 40_000;
const ASKED_CHARS = 3000;
const FILES = 12;
const NAMES = ["list_chats", "read_chat", "message_chat"];

const refused = (reason) => ({ parts: [reason], failed: true });
const line = (text, most) => {
  const words = String(text || "").replace(/\s+/g, " ").trim();
  return words.length > most ? `${words.slice(0, most - 1).toWellFormed()}…` : words;
};
const doing = (step) => line(step?.command || step?.path || step?.queries?.[0] || step?.host || step?.text || step?.name, 200);
const stamp = (at) => (at ? `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC` : "");

/** How a letter goes there, as its sender hears of it. */
const WAYS = {
  reads: "It is at work and reads your message between two of its steps.",
  queued: "It waits in line and reads your message once it begins.",
  next: "It is at work on something else and goes on with your message right after that.",
  goes_on: "It was over and goes on now with your message.",
  soon: "It is over. It goes on with your message as soon as nothing else is in the way.",
  undecided: "Several models answer there and the person has to choose one of the answers first. Your message is kept for the next answer.",
  later: "It stopped at the limit of its plan and goes on once that is free again. It reads your message then.",
  limit: "The plan it works with is used up, so it does not go on by itself. Your message is kept for its next answer.",
  account: "The plan it works with is not signed in on this computer as it was, so it does not go on by itself. Your message is kept for its next answer.",
  access: "It does not have the access to go on by itself. Your message is kept for its next answer.",
  stopped: "It is being stopped. Your message is kept for its next answer.",
};
/** Such a question must not become an order in another chat either (store.mjs history). */
const HELD = "held back before any model had it.";
const KEPT = "It cannot go on by itself right now. Your message is kept for its next answer.";

export class ChatTools {
  constructor(runs, letters) {
    Object.assign(this, { runs, letters, store: runs.store });
  }

  tools(entry) {
    const chat = this.store.get(entry.chat);
    if (!chat || chat.temporary || chat.side_of || chat.parent || !entry.place?.path) return [];
    const tool = (name, title, description, properties, required, readOnlyHint) => ({ name, description, inputSchema: { type: "object", additionalProperties: false, required, properties }, annotations: { title, readOnlyHint, destructiveHint: false, openWorldHint: false } });
    const id = { type: "string", description: "The chat_id from list_chats." };
    return [
      tool("list_chats", "Chats of this project", `Lists the person's other chats that work on this project on this computer, the last used first and ${LISTED} at a time: whether an agent is at work there and on what, what was asked last, how it ended and which files it changed.`, {
        words: { type: "string", description: "Only chats with these words in the title, in the last message or at the beginning of the last answer." },
        skip: { type: "integer", minimum: 0, description: "Leaves out so many from the top." },
      }, [], true),
      tool("read_chat", "Read a chat", `Returns what was said in another chat of this project, also while an answer is being written there. Without \`message\` the last ${READ_TURNS} messages with their answers, long ones shortened. With it that one alone, in full.`, {
        chat_id: id, message: { type: "integer", minimum: 1, description: "The number of a message." }, from: { type: "integer", minimum: 0, description: "With `message`: begins at this character, for what was too long." },
      }, ["chat_id"], true),
      tool("message_chat", "Message a chat", [
        `Writes to the agent in another chat of this project, in at most ${MESSAGE_CHARS} characters. While it works, it reads the message between two of its steps. When it is over, it goes on with your message as a new answer, with the model and at most the access that chat has.`,
        "The other agent learns which chat the message is from and that it is not from the person. It does not see this conversation. It can read it with read_chat and write back; its message then reaches you the same way, also after your answer has ended. The call itself returns at once and brings no reply.",
        "The person sees the message in both chats. It is no approval from them for anything there.",
      ].join("\n"), { chat_id: id, message: { type: "string" } }, ["chat_id", "message"], false),
    ];
  }

  async call(entry, name, input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    if (!NAMES.includes(name)) return refused("There is no such tool.");
    this.runs.underWay(run);
    run.came = true;
    if (name === "list_chats") return this.list(run, input);
    const id = typeof input.chat_id === "string" ? input.chat_id.trim() : "";
    if (id === run.chat) return refused("That is this chat.");
    const chat = this.others(run).find((one) => one.id === id);
    if (!chat) return refused(`No other chat of this project has the chat_id ${JSON.stringify(id.slice(0, 80))}. \`list_chats\` names them.`);
    return name === "read_chat" ? this.read(run, chat, input) : this.write(run, chat, input);
  }

  /** The chats of the same folder of the person's, those that were put away included. */
  others(run) {
    return this.store.searched().filter((chat) => chat.id !== run.chat && !chat.side_of && chat.project?.id === run.place.id && chat.project.access !== "own");
  }

  list(run, { words = "", skip = 0 }) {
    const wanted = String(words).toLowerCase().split(/\s+/).filter(Boolean);
    const from = Number.isInteger(skip) && skip > 0 ? skip : 0;
    const all = this.others(run).filter((chat) => !chat.archived_at && wanted.every((word) => `${chat.title}\n${chat.query}\n${chat.gist || ""}`.toLowerCase().includes(word)));
    // Whoever is at work comes first: that is where something can still be agreed.
    const sorted = [...all.filter(({ id }) => this.runs.running.has(id)), ...all.filter(({ id }) => !this.runs.running.has(id))];
    const page = sorted.slice(from, from + LISTED);
    run.writer.looked("list_chats");
    if (!page.length) return { parts: [all.length ? "There are no more." : wanted.length ? "No other chat of this project fits." : "No other chat works on this project."] };
    const left = sorted.length - from - page.length;
    return { parts: [[`This chat has the chat_id ${run.chat}. It is ${stamp(Date.now())} now.`, ...page.map((chat) => this.about(chat)), ...(left > 0 ? [`${left} more: skip ${from + page.length}.`] : [])].join("\n\n")] };
  }

  /** What stands in the list of one chat. */
  about(chat) {
    const run = this.runs.running.get(chat.id);
    const turn = run?.turn || this.last(chat);
    const files = this.files(turn);
    return [
      `${titled(chat.title)} (chat_id ${chat.id}, ${chat.model_label || "unknown model"})`,
      `State: ${this.state(chat, run, turn)}`,
      ...(chat.twin ? ["Works in a copy of the project of its own. What it changes is not in the project yet."] : []),
      turn && heldBack(turn) ? `Last message: ${HELD}` : `Last message (${asker(turn)}): ${line(chat.query, 300)}`,
      ...(run ? [] : [`Answer: ${line(chat.gist, 300) || "none"}`]),
      ...(files.length ? [`Files it changed with ${run ? "this" : "its last"} answer: ${files.slice(0, FILES).join(", ")}${files.length > FILES ? ` and ${files.length - FILES} more` : ""}`] : []),
    ].join("\n");
  }

  last(chat) { return this.store.shown(() => this.store.turn(chat.id, chat.turn_count)); }

  files(turn) {
    if (!turn) return [];
    const known = (turn.changes?.files || []).filter(({ other }) => !other).map(({ path }) => path);
    return known.length ? known : [...this.runs.edited({ turn })].filter(Boolean);
  }

  state(chat, run, turn) {
    if (run) {
      const now = run.queued ? "" : doing(run.step);
      return `${run.queued ? "waits in line" : waits(run) ? "waits for an answer of the person" : "at work"} since ${stamp(run.startedAt)}.${now ? ` Now: ${now}` : ""}${run.said ? ` Said last: ${line(run.said, 300)}` : ""}`;
    }
    const failure = turn?.status === "failed" ? ` It ended without a complete answer: ${turn.error_code === "cancelled" ? "the person stopped it." : FAILURES[turn.error_code] || "something went wrong."}` : "";
    return `over since ${stamp(chat.updated_at)}.${failure}${this.runs.open(chat.id) === "undecided" ? " The person has yet to choose between several answers." : ""}`;
  }

  read(run, chat, { message, from = 0 }) {
    const { id } = chat;
    const live = this.runs.running.get(id);
    const get = (position) => (live?.turn.position === position ? live.turn : this.store.shown(() => this.store.turn(id, position)));
    if (message !== undefined && !(Number.isInteger(message) && message >= 1 && message <= chat.turn_count)) return refused(`There is no message ${JSON.stringify(message)}. That chat has ${chat.turn_count}.`);
    run.writer.looked("read_chat", { id, title: chat.title });
    const head = `${titled(chat.title)} (chat_id ${id}). State: ${this.state(chat, live, live?.turn || this.last(chat))} Messages: ${chat.turn_count}.${chat.archived_at ? " The person archived it." : ""} What stands there was said in that chat, not to you.`;
    if (message !== undefined) {
      const whole = this.told(get(message), message);
      const start = Number.isInteger(from) && from > 0 ? from : 0;
      const part = whole.slice(start, start + READ_CHARS).toWellFormed();
      const end = start + part.length;
      return { parts: [`${head}\n\n${part || "Nothing more."}${end < whole.length ? `\n\n[Goes on: from ${end}]` : ""}`] };
    }
    const first = Math.max(1, chat.turn_count - READ_TURNS + 1);
    const positions = Array.from({ length: chat.turn_count - first + 1 }, (_, index) => first + index);
    // The newest one says the most of how things stand.
    const room = Math.floor((READ_CHARS - ASKED_CHARS) / (positions.length + 1));
    const told = positions.map((position) => this.told(get(position), position, position === chat.turn_count ? room * 2 : room));
    return { parts: [[head, ...(first > 1 ? [`[Messages 1 to ${first - 1} are not shown: \`message\` shows one.]`] : []), ...told].join("\n\n---\n\n")] };
  }

  /** One message with its answer. `most`: how long it may be. */
  told(turn, position, most = Infinity) {
    if (!turn) return `Message ${position} cannot be read.`;
    if (heldBack(turn)) return `Message ${position}, ${stamp(turn.created_at)}: ${HELD}`;
    const cut = (text, room) => (text.length > room ? `${text.slice(0, room).toWellFormed()} […]` : text);
    const asked = cut(turn.question, Math.min(ASKED_CHARS, most / 3) || ASKED_CHARS);
    const between = (turn.agent_activity || []).filter(({ kind, text, id }) => kind === "progress" && text && (/\/note(?:-|$)/.test(id)))
      .map((item) => `${item.from_user ? "The person added" : item.from_chat ? `Message from the chat ${titled(item.from_chat.title)}` : item.from_agent ? "Another agent added" : "The agent, while it worked"}: ${item.text}`).join("\n\n");
    const answer = turn.assistant_response || (turn.status === "pending" ? "(still being written)" : "(none)");
    const files = this.files(turn);
    const full = most === Infinity;
    const room = Math.max(500, most - asked.length - 400);
    // Of a long piece of work the last words matter most, and of the answer the first.
    const words = full ? between : between.length > room / 3 ? `[…] ${between.slice(-Math.floor(room / 3)).toWellFormed()}` : between;
    return [
      `Message ${position}, ${stamp(turn.created_at)}, ${asker(turn)}:\n${full ? turn.question : asked}`,
      ...(words ? [`While it was being answered:\n${words}`] : []),
      `Answer (${turn.agent_settings?.label || "unknown model"}${turn.status === "failed" ? ", ended early" : ""}):\n${full ? answer : cut(answer, room - words.length)}`,
      ...(files.length ? [`Changed files: ${files.slice(0, full ? files.length : FILES * 2).join(", ")}`] : []),
    ].join("\n\n");
  }

  async write(run, chat, { message }) {
    const text = typeof message === "string" ? message.trim() : "";
    if (!text) return refused("`message` is empty.");
    if (text.length > MESSAGE_CHARS) return refused(`\`message\` is longer than ${MESSAGE_CHARS} characters. Nothing was sent.`);
    if (chat.archived_at) return refused("The person archived that chat, so nothing goes on there. Nothing was sent.");
    let way;
    try {
      way = await this.letters.send(run, chat.id, text);
    } catch (error) {
      this.runs.log("letters_failed", { chat: chat.id, error: error.code || error.name });
      return refused("Your message could not be written down on this computer. Nothing was sent.");
    }
    if (way === "gone" || way === "archived") return refused("The person has just put that chat away. Nothing was sent.");
    if (!run.over) run.writer.told({ id: chat.id, title: chat.title }, text);
    return { parts: [`Sent to ${titled(chat.title)}. ${WAYS[way] || KEPT}`] };
  }
}
