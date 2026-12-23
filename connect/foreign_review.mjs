/**
 * What consens' models found, brought by the page: believed as little as any
 * other input. Only the fields the page draws, in bounded length, stay, and
 * without what signs in somewhere, like the marks of a plan (marks.mjs).
 */
import { KINDS, keptSource } from "./marks.mjs";
import { withoutSecrets } from "./secrets.mjs";

/** How a review can end. */
export const REVIEW_STATES = ["succeeded", "partial", "failed", "cancelled"];
const REVIEWERS = 9;
const CLAIMS = 200;
const MARKS = 200;
const ENDS = ["completed", "failed", "stopped"];

const object = (value) => (value && typeof value === "object" ? value : {});
const list = (value, most) => (Array.isArray(value) ? value.slice(0, most).map(object) : []);
const text = (value, most) => (typeof value === "string" ? value.slice(0, most).toWellFormed() : "");
const said = (value, most) => text(withoutSecrets(text(value, 2 * most)), most);
/** Words of the answer, by which the page finds them there again. Whatever else stands in their place is only said. */
const quoted = (value, most, answer) => (answer.includes(text(value, most)) ? text(value, most) : said(value, most));
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
/** Without the fields that hold nothing. */
const filled = (fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== ""));

const mark = (given, answer) => ({
  model: text(given.model, 100), kind: KINDS.includes(given.kind) ? given.kind : "doubtful", note: said(given.note, 1300),
  ...filled({
    source: keptSource(given.source), mark: count(given.mark), target: quoted(given.target, 500, answer),
    quote: said(given.quote, 900), check_question: said(given.check_question, 200),
  }),
});

export function foreignReview(given, answer) {
  const { reviewers, claims, unplaced } = object(given);
  return {
    reviewers: list(reviewers, REVIEWERS).map((reviewer) => ({
      provider: text(reviewer.provider, 40), provider_label: text(reviewer.provider_label, 100),
      model: { model: text(object(reviewer.model).model, 200), label: text(object(reviewer.model).label, 100) },
      status: ENDS.includes(reviewer.status) ? reviewer.status : "failed",
      ...(reviewer.failure ? { failure: { code: text(object(reviewer.failure).code, 60), error: said(object(reviewer.failure).error, 400) } } : {}),
    })),
    ...(Array.isArray(claims) ? {
      claims: list(claims, CLAIMS).map((claim) => ({
        anchor: quoted(claim.anchor, 600, answer), audit: true, kind: KINDS.includes(claim.kind) ? claim.kind : "doubtful", agree: [],
        dissent: list(claim.dissent, MARKS).map((one) => mark(one, answer)), ...filled({ sentence_id: count(claim.sentence_id), anchor_occurrence: count(claim.anchor_occurrence) }),
      })),
      unplaced: list(unplaced, MARKS).map((one) => mark(one, answer)), process: [],
    } : {}),
  };
}
