/** What of a chat is the person's own word, beside what began there by itself. */

/** Whether a turn is a message of the person's. */
export function prompted(turn) {
  const { planned, fixing } = turn?.agent_settings || {};
  return Boolean(turn) && !planned && !fixing;
}

/** The model the person asked last, as of this turn, and how much it was to think. Undefined where only tasks ran. */
export const chosen = (turn) => turn?.agent_settings.chosen || (prompted(turn) ? turn.agent_settings.selection : undefined);
