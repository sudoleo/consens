/**
 * One place is one note, wherever the page counts: the head over the answer,
 * the row under it, the activity, the reader and the marks in the text. The
 * same cases run through the server's count (tests/test_review_places.py).
 */
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const CASES = JSON.parse(fs.readFileSync("tests/fixtures/review_places.json", "utf8"));
const opened = [];
afterEach(() => opened.splice(0).forEach(dom => dom.window.close()));

function boot(text) {
  const env = loadScripts(["static/js/user-settings.js", "static/js/consensus-anchor.js", "static/js/consensus-insights.js",
    "static/js/agent-review.js", "static/js/agent-review-panels.js"], {
    body: `<div id="consensusAnswerBody" class="consensus-answer-body"><p>${text}</p></div>
      <div id="claimPopover" hidden></div><div id="claimSheetBackdrop" hidden></div>`,
    before(window) {
      window.App = window.App || {};
      window.App.consensusBodyEl = () => window.document.getElementById("consensusAnswerBody");
      window.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
    },
  });
  opened.push(env.dom);
  env.window.Element.prototype.scrollIntoView = function () {};
  return env;
}

function shown(audit, text = (audit.claims || []).map(claim => claim.anchor).join(" ") || "Answer.") {
  const { window: w, document: d } = boot(text);
  const body = d.getElementById("consensusAnswerBody");
  body.dataset.markdown = text;
  let context = null;
  w.App.answerReader = { openContext: value => { context = value; }, refreshContext() {}, isOpen: () => false };
  const review = { mode: "audit", status: "succeeded", answer_version: 1, answer_hash: "h", comparisons: [],
    versions: [{ id: 1, text, hash: "h", status: "succeeded" }],
    audit: { unplaced: [], process: [], ...structuredClone(audit),
      reviewers: [{ provider_label: "OpenAI", status: "completed" }] } };
  w.App.agentReview.render(body, review, { key: "t1", ended: true });
  const history = d.createElement("div");
  w.App.agentReview.renderActivity(history, review, text, { ended: true });
  const cell = d.querySelector('.agent-evidence-link[data-section="differences"]');
  cell?.click();
  const panel = context?.renderPanel("differences");
  return { body, panel, cell: cell?.getAttribute("aria-label") || "", head: w.App.agentReview.headNote(review, true).parts[1],
    history: history.querySelector(".agent-activity-check span")?.textContent || "" };
}

const notes = count => (count === 1 ? "1 note" : `${count} notes`);
describe("one count of a review's places", () => {
  it.each(CASES.map(entry => [entry.name, entry]))("%s", (_, { audit, open, answer }) => {
    const page = shown(audit);
    const fixed = (audit.feedback?.findings || []).filter(finding => finding.state === "corrected").length;
    expect(page.head).toBe(open ? `${notes(open)} open` : "no objections");
    expect(page.cell).toBe(open + fixed ? notes(open + fixed) : "");
    if (!open) return;
    expect(page.history).toBe(notes(open + fixed));
    // The reader lists as many places, and its tally adds up to them.
    expect(page.panel.querySelectorAll(":scope > .agent-audit-passage")).toHaveLength(answer);
    const tally = [...page.panel.querySelectorAll(".agent-audit-tally > span")];
    expect(tally.reduce((sum, part) => sum + parseInt(part.textContent, 10), 0)).toBe(open);
  });

  it("marks one place over two sentences as one passage in the text", () => {
    const note = { model: "OpenAI", kind: "wrong", note: "Neither holds.", mark: 1 };
    const { body } = shown({ claims: ["The first one opened in May.", "The second one opened in June."]
      .map(anchor => ({ anchor, kind: "wrong", audit: true, agree: [], dissent: [note] })) });
    const marks = [...body.querySelectorAll(".cx-claim.is-audit")];
    expect(marks.length).toBeGreaterThan(1);
    expect(marks.filter(mark => mark.getAttribute("role") === "button")).toHaveLength(1);
  });
});
