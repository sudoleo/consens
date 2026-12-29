/**
 * Going on after an answer was cut off: by a crash, a full plan, a lost line.
 * Nothing goes on by itself. When the person says so, the provider program
 * takes up its own record of the chat, and what that record cannot know is told
 * here: that it was cut off, what was at work then, and what became of helpers.
 */
import { FAILURES, TOOLS } from "./frames.mjs";
import { attributed } from "./spoken.mjs";

const QUESTION_SHOWN = 2000;
/** The end of it is where the next words belong. */
const TEXT_SHOWN = 12_000;
const STEPS_SHOWN = 40;
const STEP_CHARS = 300;
/** Nothing there to go on with, or not wanted by the person. */
const FINAL = ["cancelled", "too_large", "not_eligible", "declined"];

const line = (text) => String(text).replace(/\s+/g, " ").trim().slice(0, STEP_CHARS);
const tools = (turn) => turn.agent_activity.filter((item) => item.kind === "tool");

/** Writer.unstarted shows an MCP startup failure as a tool, although nobody called it. */
export function calledTool(item) {
  return item.kind === "tool" && !(item.name === TOOLS.own && item.tool === "" && item.id?.includes("/unstarted-"));
}

/** A note from the person belongs in the conversation. Neither it nor a
 * thought summary nor a copy warning means the model acted on the previous interruption. */
export function withoutWork(turn) {
  return !turn.assistant_response?.trim() && !turn.agent_activity?.some(item =>
    calledTool(item) || item.kind === "hold" ||
    (item.kind === "progress" && item.step_id !== "copy" && !item.from_user && !item.from_agent && item.summary_source !== "provider_summary"));
}

/** A lost session after dispatch can hide work even before the first event arrives. */
export function resumable(turn) {
  const code = turn?.agent_failure?.code || turn?.error_code;
  return turn?.status === "failed" && !FINAL.includes(code) && (turn.begun === true || turn.resumed === true || code === "session_uncertain");
}

function stepOf(item) {
  const what = item.command || item.path || item.queries?.join(", ") || item.host || item.url || item.helpers?.map(({ title }) => title).join(", ") || (item.chat ? `${item.chat.title}${item.text ? `: ${item.text}` : ""}` : "");
  return `- ${item.name}${what ? `: ${line(what)}` : ""}${item.status === "succeeded" ? "" : item.status === "cancelled" ? " (cut off, may have taken effect)" : " (failed)"}`;
}

/** The work of an answer in lines, the last ones where there are too many. */
export function stepsOf(turn, wanted = () => true) {
  const steps = tools(turn).filter((item) => item.name !== "vm_share_file" && !item.messages && !item.items && wanted(item));
  const left = steps.length - STEPS_SHOWN;
  return [...(left > 0 ? [`(${left} earlier steps)`] : []), ...steps.slice(-STEPS_SHOWN).map(stepOf)].join("\n");
}

/**
 * What stands before the message that follows a cut-off answer. `held`: the
 * provider's own record has the answer, so only what it misses is said.
 */
export function cutOff(turn, { held, helpers = [] }) {
  const steps = stepsOf(turn, held ? (item) => item.status === "cancelled" : undefined);
  const asked = attributed(turn), question = asked.length > QUESTION_SHOWN ? `${asked.slice(0, QUESTION_SHOWN).toWellFormed()}…` : asked;
  // Both programs write a text down only once it is whole, but the person has read the beginning.
  const text = held ? turn.assistant_response.trim() : "";
  return [
    "<answer_cut_off>",
    `The answer before this message ended early at ${turn.failed_at}: ${FAILURES[turn.agent_failure.code]}`,
    ...(held ? [`It was the answer to: ${question}`] : []),
    ...(steps ? [held ? "At work at that moment:" : "Its steps:", steps] : []),
    ...(text ? [`The person has this much of its text and keeps it${text.length > TEXT_SHOWN ? " (its end)" : ""}. What is written now stands below it:`, text.slice(-TEXT_SHOWN).toWellFormed()] : []),
    ...(helpers.length ? ["Its helpers, under their numbers for this answer:", ...helpers] : []),
    "</answer_cut_off>",
  ].join("\n");
}
