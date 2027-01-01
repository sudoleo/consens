/**
 * Questions an answer leaves to the person: they stand under it to be tapped,
 * and until they are settled the chat needs the person (docs/connect.md
 * "Offene Fragen"). Nothing waits for them, unlike a question of asking.mjs.
 *
 * They belong to the chat, not to the answer: whatever wakes the chat
 * meanwhile, they stay until the person answers, writes or closes them, or the
 * model takes them back. `chat.questions` is the only place that knows it.
 * What the person picks is a message like any other. It allows nothing.
 */
import { randomBytes } from "node:crypto";

import { say } from "./text.mjs";

export const TOOL = "leave_questions";
export const MOST_OPEN = 3;
const MOST_OPTIONS = 4;
const QUESTION_CHARS = 240, OPTION_CHARS = 80;
const ID = /^[0-9a-f]{8}$/;

const line = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const named = (questions) => questions.map(({ id, question }) => `${id} ${JSON.stringify(question)}`).join(", ");

/** What the person has before them. One whose answer is on its way (`note`) is settled as far as they can see. */
export const openIn = (chat) => (chat?.questions || []).filter(({ closed, note }) => !closed && !note);
/** In an entry of the list. A temporary chat is in none, and a helper's is the chat it helps. */
export const shownOpen = (chat) => (chat.temporary || chat.parent || chat.side_of ? [] : openIn(chat).map(({ id, question, options, recommended }) => ({ id, question, options, ...(recommended ? { recommended } : {}) })));

/** The questions as they come from a model, or the reason why not as text. */
function read(given) {
  if (!Array.isArray(given)) return "`questions` has to be a list.";
  const questions = [];
  for (const one of given) {
    const question = line(one?.question), options = Array.isArray(one?.options) ? one.options.map(line) : [];
    if (!question || question.length > QUESTION_CHARS) return `Each question needs 1 to ${QUESTION_CHARS} characters.`;
    if (options.length < 2 || options.length > MOST_OPTIONS || options.some((option) => !option || option.length > OPTION_CHARS)) return `Each question needs 2 to ${MOST_OPTIONS} options of at most ${OPTION_CHARS} characters. A field for an answer in the person's own words is always there.`;
    if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) return "The options of a question have to differ.";
    const recommended = one.recommended === undefined || one.recommended === null ? undefined : options.indexOf(line(one.recommended));
    if (recommended === -1) return "`recommended` has to be one of the options, word for word.";
    // The recommended one comes first wherever they are shown.
    const sorted = recommended === undefined ? options : [options[recommended], ...options.filter((_, index) => index !== recommended)];
    if (questions.some((other) => other.question === question)) return "Ask each question once.";
    questions.push({ question, options: sorted, ...(recommended === undefined ? {} : { recommended: true }) });
  }
  return questions;
}

/**
 * What a call changes: `{ add, withdraw }`, or the reason why not as text.
 * `left` is what the same answer left before. The same question again stands
 * in the place of the old one.
 */
export function leave(chat, left, { questions = [], withdraw = [] } = {}) {
  const asked = read(questions);
  if (typeof asked === "string") return asked;
  if (!Array.isArray(withdraw) || withdraw.some((id) => !ID.test(id))) return "`withdraw` has to be a list of the ids of open questions.";
  if (!asked.length && !withdraw.length) return "Give `questions`, `withdraw` or both.";
  const before = openIn(chat).filter(({ id }) => !left.withdraw.includes(id));
  const strange = withdraw.find((id) => ![...before, ...left.add].some((one) => one.id === id));
  if (strange) return `No question with the id ${strange} is open. Open now: ${named([...before, ...left.add]) || "none"}.`;
  const replaced = (one) => withdraw.includes(one.id) || asked.some(({ question }) => question === one.question);
  const stay = before.filter((one) => !replaced(one)), mine = left.add.filter((one) => !replaced(one));
  const count = stay.length + mine.length + asked.length;
  if (count > MOST_OPEN) return `At most ${MOST_OPEN} questions can be open at once, this would make ${count}. Open now: ${named([...stay, ...mine])}. Leave only what really is the person's to decide, and withdraw what no longer matters.`;
  const add = [...mine, ...asked.map((one) => ({ id: randomBytes(4).toString("hex"), ...one }))];
  return { add, withdraw: [...left.withdraw, ...before.filter(replaced).map(({ id }) => id)] };
}

/** The questions as text, so that they are in every copy of the answer: for a page that cannot show them, another model, a shared chat. */
export function asText(questions, language) {
  const mark = say("question.recommended", language);
  return questions.map(({ question, options, recommended }) => `**${question.replaceAll("*", "\\*")}**\n\n${options.map((option, index) => `- ${option}${recommended && !index ? ` (${mark})` : ""}`).join("\n")}`).join("\n\n");
}

/** The chat as the end of this answer leaves it. */
export function kept(chat, turn, { add, withdraw }) {
  const stay = (chat.questions || []).filter(({ id }) => !withdraw.includes(id));
  const open = new Set(openIn({ questions: stay }).map(({ question }) => question));
  return withQuestions(chat, [...stay, ...add.filter(({ question }) => !open.has(question)).map((one) => ({ ...one, turn: turn.id, at: new Date().toISOString() }))].slice(-2 * MOST_OPEN));
}

export function withQuestions({ questions: _questions, ...chat }, questions) {
  return questions?.length ? { ...chat, questions } : chat;
}

/** Whether all of these can still be answered. After a failed message its own answers still can: it is sent again. */
export function answerable(chat, ids, last = null) {
  const again = last?.status === "failed" ? last.agent_settings.answers || [] : [];
  return ids.every((id) => openIn(chat).some((one) => one.id === id) || again.includes(id));
}
export const readAnswers = (value) => (value === undefined ? null : Array.isArray(value) && value.length && value.length <= MOST_OPEN && new Set(value).size === value.length && value.every((id) => ID.test(id)) ? value : false);

/**
 * What a message does to them as its answer begins. The person's own words
 * settle all of them, for they saw the questions and wrote instead; `answers`
 * names those they tapped, and the others stay. Nobody spoke: they all stay.
 * `told` is what the model hears of it.
 */
export function spoken(chat, { silent = false, answers = null } = {}) {
  const all = chat.questions || [], open = openIn(chat);
  const closed = all.filter((one) => one.closed);
  const settled = silent ? [] : answers ? open.filter(({ id }) => answers.includes(id)) : open;
  const stay = all.filter((one) => !closed.includes(one) && !settled.includes(one));
  return { chat: withQuestions(chat, stay), told: { closed, instead: answers ? [] : settled, open: openIn({ questions: stay }), silent } };
}

export function questionsNote({ closed = [], instead = [], open = [], silent = false } = {}) {
  const words = [
    instead.length && `You had left open: ${instead.map(({ question }) => JSON.stringify(question)).join(", ")}. The person wrote this message instead of tapping an answer, so these count as answered and are no longer shown. If one is still undecided and still matters, leave it again with \`${TOOL}\`.`,
    closed.length && `The person closed without an answer: ${closed.map(({ question }) => JSON.stringify(question)).join(", ")}. Do not ask this again unless something new makes it necessary.`,
    open.length && `Still open to the person from before: ${named(open)}. They stay where the person sees them, so do not repeat them. Withdraw one with \`${TOOL}\` as soon as it is settled or no longer matters.${silent ? " If the person writes to you meanwhile, that counts as their answer to them." : ""}`,
  ].filter(Boolean);
  return words.length ? `\n\n[consens, written by the app: ${words.join(" ")}]` : "";
}

/** The person said something while an answer runs: what it settles is out of their sight, and gone once the model has read it. */
export function claimed(chat, note, answers) {
  const taken = openIn(chat).filter(({ id }) => !answers || answers.includes(id)).map(({ id }) => id);
  return taken.length ? { ...chat, questions: chat.questions.map((one) => (taken.includes(one.id) ? { ...one, note } : one)) } : null;
}
export const claimedBy = (chat, note) => Boolean(chat?.questions?.some((one) => one.note === note));
export const heardIn = (chat, note) => withQuestions(chat, chat.questions.filter((one) => one.note !== note));
/** Nobody read it, so they are open again: of one `note`, or of all as the answer ends. */
export const freed = (chat, note = "") => (chat.questions?.some((one) => one.note && (!note || one.note === note))
  ? { ...chat, questions: chat.questions.map(({ note: held, ...one }) => (held && note && held !== note ? { ...one, note: held } : one)) } : chat);

/** The person closes a question or takes that back. It is only gone with their next message, which tells the model. Returns null where there is none. */
export function closing(chat, ids, closed) {
  if (!ids.every((id) => chat.questions?.some((one) => one.id === id && !one.note))) return null;
  return { ...chat, questions: chat.questions.map(({ closed: before, ...one }) => (ids.includes(one.id) ? { ...one, ...(closed ? { closed: true } : {}) } : { ...one, ...(before ? { closed: before } : {}) })) };
}

/** What every answer that has the tool is told. When such a question is right stands in the tool itself. */
export const LEAVES = `If a decision only the person can make is open at the end of your answer and nothing has to wait for it, leave it with \`${TOOL}\`: they tap an answer under yours, now or later, and the chat stays marked until then. A question that stands only in your text marks nothing and is easily missed. An offer to do more is no such question.`;

const refused = (reason) => ({ parts: [reason], failed: true });

export class Questions {
  constructor(runs) {
    this.runs = runs;
  }

  /**
   * Whether the AI of a chat may leave questions there. What a project chat
   * gave to a task comes back to it with the answer, and it decides what goes
   * on to the person: two places for one question would be two reports of it.
   */
  able(chat) {
    if (!chat || chat.side_of || chat.parent || chat.temporary) return false;
    const { started_by: begun } = chat;
    const lead = begun && !begun.taken ? this.runs.store.known(begun.chat) : null;
    return !(lead?.coordinates && !lead.archived_at);
  }

  tools(entry) {
    if (!this.able(this.runs.store.get(entry.chat))) return [];
    return [{
      name: TOOL,
      description: `Leaves the person questions that are open when your answer ends. They stand under it with your options to tap and a field for their own words, and the chat and its project are marked as needing the person until they are settled. Returns at once: nobody is waited for, and the answer comes as the person's next message. Call it right before you write your final answer, and do not repeat the questions there.

For decisions only the person can make, whose answer changes what happens next and without which you could finish this answer all the same. Not for a polite offer ("Shall I also …?"), not for what you can find out or decide sensibly yourself, and not for permission for a command, a file or access, which the app asks for by itself. Where you cannot go on at all without the answer, ask with the question that waits instead.`,
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          questions: {
            type: "array", maxItems: MOST_OPEN, description: `New ones, the most important first. At most ${MOST_OPEN} are open at once. One with the same wording as an open one replaces it.`,
            items: {
              type: "object", additionalProperties: false, required: ["question", "options"],
              properties: {
                question: { type: "string", description: `One question in the person's language that is clear on its own, as plain text. At most ${QUESTION_CHARS} characters, better under 80.` },
                options: { type: "array", minItems: 2, maxItems: MOST_OPTIONS, items: { type: "string" }, description: "Short answers, one to five words each. Do not add one for something else: the person always has a field for that." },
                recommended: { type: "string", description: "The one option you recommend, word for word as in `options`. Leave it out if you have no clear recommendation, and write nothing about it into the option itself." },
              },
            },
          },
          withdraw: { type: "array", items: { type: "string" }, description: "Ids of open questions that are settled or no longer matter." },
        },
      },
      annotations: { title: "Leave questions", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }];
  }

  call(entry, _name, input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    run.came = true;
    const chat = this.runs.store.get(run.chat);
    if (!this.able(chat) || run.several) return refused("Questions cannot be left here. Write them into your answer.");
    const left = leave(chat, run.leaves || { add: [], withdraw: [] }, input);
    if (typeof left === "string") return refused(left);
    run.leaves = left;
    return { parts: [[
      left.add.length ? `When your answer ends, these stand under it: ${named(left.add)}.` : "Withdrawn when your answer ends.",
      "Now write your final answer without repeating them.",
    ].join(" ")] };
  }

  /** The end of an answer: its questions come under it. After the person's Stop it leaves none. */
  concluding(run, cancelled) {
    const { leaves } = run;
    if (!leaves || cancelled) return;
    const chat = this.runs.store.get(run.chat);
    if (!chat) return;
    const { questions = [] } = kept(chat, run.turn, leaves);
    const mine = questions.filter(({ turn }) => turn === run.turn.id);
    if (mine.length) {
      const text = asText(mine, this.runs.known.value.language);
      run.writer.adds(`${run.turn.assistant_response.trim() ? "\n\n" : ""}${text}`);
      run.turn.open_questions = { ids: mine.map(({ id }) => id), text };
    }
    run.left = mine.length > 0;
    return { ...chat, questions };
  }

  /** What is open changed without an answer ending: every page hears of it, and the phones that nobody is asked any more. */
  changed(before, chat) {
    this.runs.store.keep(chat);
    this.runs.tasks.listed(chat.id);
    if (openIn(before).length && !openIn(chat).length) this.runs.news.settled(chat.id);
  }

  /** What the person wrote into a running answer. `read` once the model has it. */
  said(chatId, note, answers) {
    const chat = this.runs.store.get(chatId), next = chat && claimed(chat, note, answers);
    // Several models read it, each for itself.
    if (next) this.changed(chat, this.runs.running.get(chatId)?.several ? heardIn(next, note) : next);
  }

  read(chatId, note) {
    const chat = this.runs.store.get(chatId);
    if (claimedBy(chat, note)) this.changed(chat, heardIn(chat, note));
  }

  /** The person took the message back. */
  unsaid(chatId, note) {
    const chat = this.runs.store.get(chatId);
    if (claimedBy(chat, note)) this.changed(chat, freed(chat, note));
  }

  close(chatId, ids, closed) {
    const chat = this.runs.store.get(chatId), next = closing(chat, ids, closed);
    if (!next) return false;
    this.changed(chat, next);
    return true;
  }
}
