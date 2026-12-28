/** What of a chat is the person's own word, beside what began there by itself. */

/** Whether a turn is a message of the person's. */
export function prompted(turn) {
  const { planned, fixing, letters } = turn?.agent_settings || {};
  return Boolean(turn) && !planned && !fixing && !letters;
}

/** Whose message a turn answers, for another model that reads it. */
export function asker(turn) {
  const { planned, fixing, letters, from_chats: chats = [] } = turn?.agent_settings || {};
  if (letters) return `from the agent of ${chats.length > 1 ? "other chats" : "another chat"}, not from the person: ${chats.map(({ title }) => JSON.stringify(title)).join(", ")}`;
  return planned ? "from a schedule the person set up" : fixing ? "sent by itself because of failed checks" : "from the person";
}

const DICTATED = "[The person dictated this message, at least in part: speech recognition may have changed or dropped words.]\n";

/** What a model reads of the person's words. `dictated` is only what the page's own microphone wrote. */
export const heardWords = (text, dictated) => (dictated ? `${DICTATED}${text}` : text);

export const agentSender = helper => helper ? `Helper ${JSON.stringify(helper)}` : "The main agent";

/** The words alone, for the chat. */
export const ownWords = (text) => (text.startsWith(DICTATED) ? text.slice(DICTATED.length) : text);

/** The message of a turn for a reviewer, which is told that it reads the person's. */
export const attributed = (turn) => (turn.agent_settings?.letters ? `[Message ${asker(turn)}]\n\n${turn.question}` : heardWords(turn.question, turn.agent_settings?.dictated));

/** The model the person asked last, as of this turn, and how much it was to think. Undefined where only tasks ran. */
export const chosen = (turn) => turn?.agent_settings.chosen || (prompted(turn) ? turn.agent_settings.selection : undefined);
