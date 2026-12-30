/**
 * Whether a reviewer read an answer, who it was and how that ended, as the
 * models hear of it: in another chat (chats_tool.mjs), about the answers of
 * their own, and about a helper whose work they had reviewed (helper_review.mjs).
 * That there was none is said as well, or a model could only guess.
 */
import { heardOf, nameOf, openNotes, verdicts } from "./corrections.mjs";
import { countPlaces } from "./counted.mjs";
import { FAILURES } from "./frames.mjs";

const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]);
const count = (number, one, many) => `${number} ${number === 1 ? one : many}`;

/** One sentence on it, with the number of notes the page shows, or "" where there is no complete answer. */
export function reviewState(turn) {
  if (turn?.status !== "completed") return "";
  const { agent_review: review } = turn;
  if (!review?.audit) return "No reviewer read it.";
  const { reviewers = [], feedback } = review.audit;
  const done = reviewers.filter(({ status }) => status === "completed");
  const names = list([...new Set((done.length ? done : reviewers).map((one) => nameOf(one, review.source)))]) || "consens";
  if (review.status === "running") return `${names} is reviewing it right now.`;
  if (!["succeeded", "partial"].includes(review.status)) {
    const code = reviewers.find(({ failure }) => failure)?.failure.code;
    return `A review by ${names} did not come about${review.status === "cancelled" ? ": the person stopped it" : FAILURES[code] ? `: ${FAILURES[code].replace(/\.$/, "")}` : ""}.`;
  }
  if (feedback?.status === "checking") return `Reviewed by ${names}, and its agent is going over the notes right now.`;
  const { open } = countPlaces(review.audit);
  const { corrected = 0, disputed = 0 } = feedback?.counts || {};
  const settled = [corrected && `${count(corrected, "was", "were")} corrected in the answer`, disputed && `${count(disputed, "was", "were")} rejected by its agent`].filter(Boolean);
  const stands = open ? count(open, "note is open", "notes are open") : settled.length ? "no note is open" : "no objections";
  return `Reviewed ${review.status === "partial" ? "in part " : ""}by ${names}: ${[stands, ...settled].join(", ")}.`;
}

/** The same with what the reviewer said. The person can keep that from the models. */
export function reviewTold(turn) {
  const state = reviewState(turn);
  const { agent_review: review } = turn || {};
  if (!["succeeded", "partial"].includes(review?.status)) return state;
  if (!heardOf(review)) return `${state} What was said there is not passed on to models.`;
  const said = verdicts(turn).map(({ reviewer, verdict }) => `${reviewer} said: ${verdict}`);
  const open = openNotes(review);
  return [state, ...said, ...(open.length ? [`The open notes, claims of the reviewer that can be right or wrong:\n${open.map((note) => JSON.stringify(note)).join("\n")}`] : [])].join("\n");
}

/** Who will read an answer that is still being written, or "". `label` names a model of a plan. */
export function reviewAhead({ check, turn }, label, what = "its answer") {
  if (check?.provider && check.depth === "along") return `${label(check.provider, check.model)} is set to read along and review ${what} at the end.`;
  if (check?.provider) return `${label(check.provider, check.model)} reviews ${what} afterwards.`;
  return check || turn.agent_settings.check === "consens" ? `Models of consens review ${what} afterwards.` : "No reviewer is set for this answer.";
}
