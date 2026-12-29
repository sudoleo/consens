import { expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { marked } from 'marked';
import DOMPurify from 'dompurify';

function setup({ body = '<section><div id="answer"></div></section>' } = {}) {
  return loadScripts(["static/js/agent-corrections.js", "static/js/agent-review.js", "static/js/agent-review-panels.js"], { body, before(w) {
    w.injectMarkdown = vi.fn((el, text) => { el.textContent = text; });
    w.renderStoredConsensusClaims = vi.fn(); w.renderStoredDifferenceCards = vi.fn(); w.renderStoredAuditMarks = vi.fn();
    w.App = { answerReader: { openContext: vi.fn(), refreshContext: vi.fn() } };
    w.marked = marked; w.DOMPurify = DOMPurify(w);
  }});
}
function snapshot() {
  return { status: "succeeded", answer_version: 1, answer_hash: "answer-hash",
    versions: [{ id: 1, text: "Exact answer.", hash: "answer-hash" }],
    comparisons: [1, 2].map(i => ({ id: `c${i}`, basis_hash: `b${i}`, question: `Question ${i}`, reason: "Different perspectives",
      status: "succeeded", answers: [{ provider: "openai", model: { label: "GPT" }, text: "<script>unsafe</script>", sources: [{ url: "javascript:bad()" }, { url: "https://example.org", title: "Source" }] }] })),
    checks: [1, 2].map(i => ({ comparison_id: `c${i}`, basis_hash: `b${i}`, answer_hash: "answer-hash", status: "succeeded", differences_data: { claims: [{ anchor: `claim${i}` }], differences: [] } })) };
}
it('explains the recorded comparison in the duration disclosure and opens its original evidence', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'), details = d.createElement('div');
  body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.comparisons[0].reason = '<img src=x> Compare costs';
  review.checks[0].differences_data.differences = [{type:'contradiction',claim:'Whether five seats are included'}];
  // Activity renders before the answer's reader contexts are registered.
  w.App.agentReview.renderActivity(details, review, body.dataset.markdown);
  w.App.agentReview.render(body, review);
  expect(details.hidden).toBe(false);
  expect(details.textContent).toContain('Comparison 1 · 1 model answer');
  expect(details.textContent).toContain('Models: GPT');
  expect(details.textContent).toContain('Disagreement: Whether five seats are included');
  expect(details.querySelector('img')).toBeNull();
  details.querySelector('button').click();
  expect(w.App.answerReader.openContext).toHaveBeenLastCalledWith(expect.objectContaining({key:'agent-evidence:c1'}),
    expect.objectContaining({section:'answers'}));
  // An equivalent saved snapshot still shares usable reader contexts.
  const saved = structuredClone(review);
  w.App.agentReview.renderActivity(details, saved, body.dataset.markdown);
  w.App.agentReview.render(body, saved);
  details.querySelectorAll('button')[1].click();
  expect(w.App.answerReader.openContext).toHaveBeenLastCalledWith(expect.objectContaining({key:'agent-evidence:c1'}),
    expect.objectContaining({section:'differences'}));
  dom.window.close();
});
it('marks pages read for an answer without a comparison in its sources', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer');
  body.dataset.markdown = 'The winner finished in 7:47:27.';
  const review = {status: 'direct', comparisons: [], versions: [],
    read_sources: [{url: 'https://www.tri247.com/live', status: 'completed'}]};
  w.App.agentReview.render(body, review, {sources: [{url: 'https://www.tri247.com/live', title: 'Live'}], key: 't1', question: 'Q'});
  const button = d.querySelector('.agent-evidence-link');
  expect(button).not.toBeNull();
  button.click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel();
  expect(panel.textContent).toContain('Read by the agent');
  dom.window.close();
});
// An older comparison-mode turn that ended while its answers were still
// pending keeps saying so.
it('shows the comparison purpose while its answers and checks are still pending', () => {
  const {window: w, document: d, dom} = setup();
  const host = d.createElement('div');
  w.App.agentReview.renderActivity(host, {status:'required',comparisons:[{id:'c1',status:'running',
    question:'Which plan fits?',reason:'Compare cost and flexibility',answers:[]}]}, '');
  expect(host.hidden).toBe(false);
  expect(host.textContent).toContain('Collecting answers…');
  expect(host.textContent).toContain('Compare cost and flexibility');
  expect([...host.querySelectorAll('button')].every(b => b.disabled)).toBe(true);
  expect(host.textContent).not.toContain('Checked ·');
  dom.window.close();
});
it('keeps partial and stale reviews honest in activity insights and clears them for another turn', () => {
  const {window: w, document: d, dom} = setup();
  const details = d.createElement('div'), review = snapshot();
  review.checks[0].status = 'partial';
  review.checks[0].issues = [{code:'coverage_unavailable'}];
  review.checks[0].differences_data.differences = [{type:'contradiction',claim:'A recorded disagreement'}];
  w.App.agentReview.renderActivity(details, review, 'Exact answer.');
  expect(details.textContent).toContain('Partly checked');
  expect(details.textContent).toContain('The answer check couldn’t compare each sentence');
  w.App.agentReview.renderActivity(details, review, 'Changed answer.');
  expect(details.textContent).toContain('Answer check pending');
  expect(details.textContent).not.toContain('A recorded disagreement');
  expect(details.textContent).not.toContain('Checked ·');
  review.comparisons[0].basis_hash = 'changed';
  w.App.agentReview.renderActivity(details, review, 'Exact answer.');
  expect(details.querySelector('.agent-activity-insight').textContent).not.toContain('A recorded disagreement');
  w.App.agentReview.renderActivity(details, null, 'Another answer.');
  expect(details.hidden).toBe(true);
  expect(details.childElementCount).toBe(0);
  dom.window.close();
});
it("uses the shared markers only for the exact answer and selected comparison basis", () => {
  const { window: w, document: d, dom } = setup();
  const body = d.getElementById("answer"); body.dataset.markdown = "Exact answer.";
  w.App.agentReview.render(body, snapshot());
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(1);
  const select = d.querySelector('[aria-label="Comparison basis"]');
  select.value = 'agent-evidence:c2'; select.dispatchEvent(new w.Event('change'));
  expect(w.renderStoredConsensusClaims.mock.calls[1][1].claims[0].anchor).toBe("claim2");
  expect(d.querySelectorAll('.agent-basis-select, .agent-comparison')).toHaveLength(0);
  expect(d.querySelector(".agent-review script")).toBeNull();
  d.querySelector('[data-section="sources"]').click();
  const context = w.App.answerReader.openContext.mock.calls[0][0];
  expect(context.renderPanel('sources').querySelectorAll('a')).toHaveLength(1);
  expect(context.answers[0].text).toBe('<script>unsafe</script>');
  w.renderStoredConsensusClaims.mock.calls[1][4].focusDifference(2);
  expect(w.App.answerReader.openContext).toHaveBeenLastCalledWith(context, expect.objectContaining({ section: 'differences', index: 2 }));
  body.dataset.markdown = "Changed answer.";
  w.App.agentReview.render(body, snapshot());
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(2);
  expect(d.querySelector(".agent-review-status").textContent).toContain("Answer check pending");
  expect(w.injectMarkdown).toHaveBeenLastCalledWith(body, "Changed answer.", []);
  dom.window.close();
});
it('ignores the contradiction source check that older saved turns still carry', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot(); review.check_sources = true;
  review.checks[0].differences_data.differences = [{type: 'contradiction', claim: 'Start times differ'}];
  review.checks[0].source_verification = {answer_version: 'answer-hash', run_id: 'c1', basis_hash: 'b1', status: 'partial',
    job_id: 'job-1', check_type: 'contradiction_evidence',
    scope: {checked_contradictions: 0, contradictions: 0, detected_contradictions: 1, excluded_contradictions: 1}};
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, review, body.dataset.markdown);
  expect(details.textContent).toContain('Disagreement: Start times differ');
  expect(details.textContent).not.toMatch(/source check/i);
  w.App.agentReview.render(body, review);
  const link = d.querySelector('[data-section="differences"]');
  expect(link.getAttribute('aria-label')).toBe('1 contradiction');
  expect(d.querySelector('.agent-review-status').textContent).toBe('');
  link.click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.querySelector('.agent-source-check')).toBeNull();
  expect(panel.textContent).not.toMatch(/source check/i);
  expect(panel.querySelector('.agent-evidence-footer').childElementCount).toBe(0);
  dom.window.close();
});
it('collects chat search, answer links and comparison citations into one source view', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  body.innerHTML = '<a href="https://example.org/chat">Chat citation</a><a href="javascript:bad()">Bad</a>';
  const review = snapshot();
  review.comparisons[0].answers[0].sources = [];
  review.comparisons[0].answers[0].text = 'Read [the comparison](https://example.org/plan).';
  w.App.agentReview.render(body, review, {events: [{sources: [{url: 'https://example.org/search', title: 'Search result'}, {url: 'https://example.org/chat#citation'}]}]});
  d.querySelector('[data-section="sources"]').click();
  const context = w.App.answerReader.openContext.mock.calls[0][0];
  expect([...context.renderPanel('sources').querySelectorAll('a')].map(a => a.href)).toEqual([
    'https://example.org/search', 'https://example.org/chat', 'https://example.org/plan', 'https://example.org/']);
  dom.window.close();
});
it('marks the sources the agent read itself, only when the read completed', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.comparisons[0].answers[0].sources = [{url: 'https://example.org/report', title: 'Report'},
    {url: 'https://example.org/missing', title: 'Missing'},
    // Another spelling of the read page, and the Google redirect it was cited by.
    {url: 'http://Example.org/report/', title: 'Report again'},
    {url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/x', title: 'gov.example'}];
  review.read_sources = [{url: 'https://example.org/report#top', status: 'completed'},
    {url: 'https://example.org/missing', status: 'failed'}, {url: 'javascript:bad()', status: 'completed'},
    {url: 'https://gov.example/page', cited_url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/x', status: 'completed'}];
  w.App.agentReview.render(body, review);
  d.querySelector('[data-section="sources"]').click();
  const items = [...w.App.answerReader.openContext.mock.calls[0][0].renderPanel('sources').querySelectorAll('li')];
  const marked = items.filter(li => li.querySelector('.agent-source-read')).map(li => li.querySelector('a').href);
  expect(marked).toEqual(['https://example.org/report', 'http://example.org/report/',
    'https://vertexaisearch.cloud.google.com/grounding-api-redirect/x']);
  expect(items.find(li => li.querySelector('.agent-source-read')).textContent).toContain('Read by the agent');
  dom.window.close();
});
it('makes search sources available without a comparison, including saved legacy activities', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer');
  w.App.agentReview.render(body, null, {key: 'saved-turn', events: [{sources: [{url: 'https://example.org/search'}]}]});
  d.querySelector('[data-section="sources"]').click();
  const context = w.App.answerReader.openContext.mock.calls[0][0];
  expect(context.sections).toEqual(['sources']);
  expect(context.renderPanel('sources').querySelector('a').href).toBe('https://example.org/search');
  expect(d.querySelector('.agent-review-status')).toBeNull();
  w.App.agentReview.render(body, null, {key: 'another-turn', question: 'A different question', sources: [{url: 'https://example.org/search'}]});
  d.querySelector('[data-section="sources"]').click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[0]).toMatchObject({ key: 'agent-sources:another-turn', question: 'A different question' });
  dom.window.close();
});
it("rejects stale comparison bindings and distinguishes incomplete results", () => {
  const { window: w, document: d, dom } = setup();
  const body = d.getElementById("answer"); body.dataset.markdown = "Exact answer.";
  const review = snapshot(); review.status = "partial"; review.checks[0].basis_hash = "stale";
  w.App.agentReview.render(body, review);
  expect(w.renderStoredConsensusClaims).not.toHaveBeenCalled();
  expect(d.body.textContent).toContain("Answer check pending");
  const select = d.querySelector('[aria-label="Comparison basis"]');
  select.value = 'agent-evidence:c2'; select.dispatchEvent(new w.Event('change'));
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(1);
  w.injectMarkdown.mockClear();
  select.value = 'agent-evidence:c1'; select.dispatchEvent(new w.Event('change'));
  expect(w.injectMarkdown).toHaveBeenCalledWith(body, "Exact answer.", []);
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(1);
  review.status = "succeeded";
  w.App.agentReview.render(body, review);
  expect(d.querySelector(".agent-review-status").textContent).toContain("Answer check pending");
  dom.window.close();
});

function partialReview() {
  const review = snapshot();
  review.status = 'partial'; review.comparisons = review.comparisons.slice(0, 1); review.checks = review.checks.slice(0, 1);
  review.comparisons[0].status = 'partial';
  review.comparisons[0].failed_models = [{label: 'GPT Luna', model: 'openai/test',
    failure: {code: 'provider_rate_limited', error: 'This model is temporarily rate limited.'}}];
  const check = review.checks[0]; check.status = 'partial';
  check.differences_data.judges = {differences: {provider: 'Gemini'}, coverage: {missing: 0}};
  return review;
}
it('explains a missing model without reporting a failed check, including older saved reviews', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = partialReview();
  for (const persistedIssues of [undefined, [{code: 'models_unavailable', count: 1}]]) {
    review.checks[0].issues = persistedIssues;
    w.App.agentReview.render(body, review);
    // A missing model does not change how far the marks can be trusted, so
    // the line under the answer stays silent; the reader panel explains it.
    expect(d.querySelector('.agent-review-status').textContent).toBe('');
    expect(d.querySelector('.agent-review-status').hidden).toBe(true);
    expect(d.querySelector('.agent-review-summary').hidden).toBe(true);
    expect(d.querySelector('.agent-review-status').dataset.state).toBe('partial');
    expect(d.querySelector('[data-section="answers"]').textContent).toBe('Answers1');
    d.querySelector('[data-section="differences"]').click();
    const context = w.App.answerReader.openContext.mock.calls.at(-1)[0];
    const panel = context.renderPanel('differences');
    // One quiet line; the missing model is detail on demand behind it.
    const status = panel.querySelector('.agent-evidence-status');
    expect(status.tagName).toBe('DETAILS');
    expect(status.open).toBe(false);
    expect(status.querySelector('summary').textContent).toBe('1 of 2 models answered');
    expect(status.querySelector('.agent-evidence-status-detail').textContent).toBe('GPT Luna: no answer, the provider was busy.');
    expect(panel.firstElementChild).toBe(status);
    expect(panel.querySelectorAll(':scope > p.agent-review-note')).toHaveLength(0);
    expect(panel.textContent).not.toContain('Checked ·');
    expect(context.answers.at(-1).error).toContain('the provider was busy');
  }
  dom.window.close();
});
it('writes the status line in the page language, one part at a time', () => {
  const {window: w, document: d, dom} = setup();
  // The joined line has no dictionary entry; its parts do (docs/i18n.md).
  const german = {'1 of 2 models answered': '1 von 2 Modellen haben geantwortet', 'Partly checked': 'Teilweise geprüft'};
  w.App.t = text => german[text] ?? text;
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = partialReview(); delete review.checks[0].differences_data.judges.coverage;
  w.App.agentReview.render(body, review);
  d.querySelector('[data-section="differences"]').click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.querySelector('.agent-evidence-status summary').textContent)
    .toBe('1 von 2 Modellen haben geantwortet · Teilweise geprüft');
  dom.window.close();
});
it.each([
  ['coverage', 'The answer check couldn’t compare each sentence', 'Partly checked'],
  ['sentences', '2 sentences could not be checked', '']
])('keeps %s failures distinct from unavailable comparison models', (kind, reason, line) => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = partialReview(); const check = review.checks[0];
  if (kind === 'coverage') delete check.differences_data.judges.coverage;
  if (kind === 'sentences') check.differences_data.judges.coverage.missing = 2;
  w.App.agentReview.render(body, review);
  // Only a missing check speaks under the answer; minor gaps stay in the panel.
  expect(d.querySelector('.agent-review-status').textContent).toBe(line);
  d.querySelector('[data-section="differences"]').click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.textContent).toContain(reason);
  const status = panel.querySelector('.agent-evidence-status');
  expect(status.querySelector('summary').textContent).toBe('1 of 2 models answered · Partly checked');
  // A missing check changes how the panel reads and stays visible; smaller
  // gaps are listed behind the status line with the missing model.
  const detail = status.querySelector('.agent-evidence-status-detail').textContent;
  if (kind === 'coverage') {
    expect(panel.querySelector('.agent-evidence-limit').textContent).toContain(reason);
    expect(detail).not.toContain(reason);
  } else {
    expect(detail).toContain(reason);
    expect(panel.querySelector('.agent-evidence-limit')).toBeNull();
  }
  dom.window.close();
});
it('opens a fully answered, finished check on its findings, without a status line', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  w.App.agentReview.render(body, review);
  d.querySelector('[data-section="differences"]').click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  // "1 model answered · Checked" said nothing the findings don't.
  expect(panel.querySelector('.agent-evidence-status')).toBeNull();
  expect(panel.textContent).not.toContain('Checked');
  const order = [...panel.children].map(child => child.className);
  expect(order).toEqual(['agent-evidence-differences', 'agent-evidence-footer']);
  const footer = panel.querySelector('.agent-evidence-footer');
  // No standing disclaimers or context toggle: the footer stays empty.
  expect(footer.textContent).not.toContain('Model agreement is not independent fact checking.');
  expect(footer.querySelector('.agent-evidence-context')).toBeNull();
  expect(footer.childElementCount).toBe(0);
  dom.window.close();
});

it('adds no note under a checked answer and one calm sentence otherwise', () => {
  const {window: w, dom} = setup();
  const note = w.App.agentReview.failureNote;
  const failure = {code: 'provider_error', error: 'The model provider could not finish this request. Trying again in a moment usually works.'};
  const review = {status: 'succeeded', answer_version: 1, answer_hash: 'h', versions: [{id: 1, text: 'Checked answer.', hash: 'h'}]};
  expect(note(failure, review, 'Checked answer.')).toBe('');
  expect(note(failure, {...review, status: 'failed'}, 'Checked answer.')).toMatch(/^This answer may be incomplete/);
  expect(note(failure, review, 'Another text.')).toMatch(/^This answer may be incomplete/);
  expect(note(failure, null, '')).toBe(failure.error);
  // Stopped by the reader: the head over it says so, live and after a reload.
  expect(note({code: 'cancelled', error: 'Response stopped.'}, null, 'Half an')).toBe('');
  dom.window.close();
});

it.each([
  [[{code: 'insufficient_answers'}], 'Not compared · fewer than two models answered'],
  [[{code: 'differences_unavailable'}], 'Disagreements not checked'],
  [[{code: 'models_unavailable', count: 2}, {code: 'truncated_answers', count: 1}], ''],
])('speaks under the answer only when the check itself is limited (%j)', (issues, text) => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = partialReview();
  review.checks[0].issues = issues;
  w.App.agentReview.render(body, review);
  const status = d.querySelector('.agent-review-status');
  expect(status.textContent).toBe(text);
  expect(status.hidden).toBe(!text);
  dom.window.close();
});
it('names an output limit as the reason a comparison model gave no answer', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = partialReview();
  review.comparisons[0].failed_models[0].failure = {code: 'output_limit'};
  w.App.agentReview.render(body, review);
  d.querySelector('[data-section="differences"]').click();
  const context = w.App.answerReader.openContext.mock.calls.at(-1)[0];
  expect(context.answers.at(-1).error).toContain('whole output allowance');
  expect(context.answers.at(-1).error).not.toContain('did not respond');
  dom.window.close();
});
it('shows a model stopped mid-answer as a marked, readable incomplete answer, and a cut-off one as marked', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = partialReview();
  review.comparisons[0].failed_models[0] = {...review.comparisons[0].failed_models[0],
    failure: {code: 'late_cutoff'}, partial_text: 'First half of an answer'};
  review.comparisons[0].answers[0].truncated = true;
  w.App.agentReview.render(body, review);
  d.querySelector('[data-section="differences"]').click();
  const context = w.App.answerReader.openContext.mock.calls.at(-1)[0];
  const stopped = context.answers.at(-1);
  expect(stopped.status).toBe('incomplete');
  expect(stopped.text).toBe('First half of an answer');
  expect(stopped.error).toContain('Not used for the answer or its check');
  expect(context.answers[0]).toMatchObject({status: 'complete', badge: 'Cut off'});
  const panel = context.renderPanel('differences');
  expect(panel.textContent).toContain('GPT Luna: stopped before it finished, it was still writing when the answer was finished.');
  dom.window.close();
});
// A saved answer check and the reviewers' marks share the reveal.
it('strokes the marks on once, in reading order, when an answer is first checked', () => {
  vi.useFakeTimers();
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer');
  body.dataset.markdown = 'Exact answer.';
  w.matchMedia = () => ({ matches: false });
  w.renderStoredConsensusClaims = vi.fn(el => {
    el.innerHTML = '<span class="cx-claim is-unanimous">One.</span> <span class="claim-badge">2/2</span>'
      + ' <span class="cx-claim is-major">Two.</span>';
  });
  let now = 1000;
  w.performance.now = () => now;
  const review = snapshot();
  w.App.agentReview.render(body, review, { reveal: true });
  expect(body.classList.contains('is-marks-revealing')).toBe(true);
  // A live update with the same text and check keeps the marked DOM.
  const span = body.querySelector('.cx-claim');
  w.App.agentReview.render(body, { ...review, comparisons: review.comparisons.map(c => ({ ...c })) }, { reveal: true, events: [{}] });
  expect(body.querySelector('.cx-claim')).toBe(span);
  // A fresh DOM mid-reveal continues the stroke instead of restarting it.
  now = 1400; body._agentRenderSerial = 1;
  w.App.agentReview.render(body, review, { reveal: true });
  expect(parseInt(body.querySelector('.cx-claim').style.getPropertyValue('--cx-reveal-delay'))).toBe(-400);
  const [first, badge, second] = body.querySelectorAll('.cx-claim, .claim-badge');
  const delay = el => parseInt(el.style.getPropertyValue('--cx-reveal-delay'));
  expect(delay(first)).toBe(-400);
  expect(delay(badge)).toBeGreaterThan(delay(first));
  expect(delay(second)).toBeGreaterThan(delay(first));
  // So does a rebuild from a render that does not ask for the reveal itself
  // (a repaint with reveal: false).
  now = 1500; body._agentRenderSerial = 3;
  w.App.agentReview.render(body, review, {});
  expect(delay(body.querySelector('.cx-claim'))).toBe(-500);
  expect(body.classList.contains('is-marks-revealing')).toBe(true);
  vi.runAllTimers();
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  // The hand-over to the plain mark colour runs without a transition and
  // leaves no switch behind.
  expect(body.classList.contains('is-marks-settling')).toBe(false);
  expect(body.querySelector('.cx-claim').getAttribute('style') || '').not.toContain('--cx-reveal-delay');
  // After the reveal a re-rendered answer shows its marks at once.
  now = 9000; body._agentRenderSerial = 2;
  w.App.agentReview.render(body, review, { reveal: true });
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(4);
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  vi.useRealTimers();
  dom.window.close();
});
it('shows marks without animation for saved answers and reduced motion', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer');
  body.dataset.markdown = 'Exact answer.';
  w.renderStoredConsensusClaims = vi.fn(el => { el.innerHTML = '<span class="cx-claim is-unanimous">One.</span>'; });
  w.App.agentReview.render(body, snapshot());
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  const other = snapshot(); other.answer_hash = other.versions[0].hash = 'other-hash';
  other.checks.forEach(c => { c.answer_hash = 'other-hash'; });
  w.matchMedia = () => ({ matches: true });
  w.App.agentReview.render(body, other, { reveal: true });
  expect(body.querySelector('.cx-claim')).not.toBeNull();
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  dom.window.close();
});
it('leaves marks hidden by the highlight setting out of the reveal', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer');
  body.dataset.markdown = 'Exact answer.';
  w.matchMedia = () => ({ matches: false });
  w.renderStoredConsensusClaims = vi.fn(el => {
    el.innerHTML = '<span class="cx-claim is-unanimous is-marker-filtered">Green.</span> <span class="cx-claim is-major">Red.</span>';
  });
  w.App.agentReview.render(body, snapshot(), { reveal: true });
  const [green, red] = body.querySelectorAll('.cx-claim');
  expect(green.style.getPropertyValue('--cx-reveal-delay')).toBe('');
  expect(red.style.getPropertyValue('--cx-reveal-delay')).toBe('0ms');
  // With all highlights off nothing animates at all.
  const other = snapshot(); other.answer_hash = other.versions[0].hash = 'hidden-hash';
  other.checks.forEach(c => { c.answer_hash = 'hidden-hash'; });
  body.classList.remove('is-marks-revealing');
  d.body.classList.add('consensus-markers-hidden');
  w.App.agentReview.render(body, other, { reveal: true });
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  dom.window.close();
});

const claim = (anchor, extra = {}) => ({ anchor, agree: ['GPT'], dissent: [], coverage: 'supported', ...extra });
// Marks are laid over the text on screen: the real
// Markdown renderer, and a marker that wraps its anchor where it stands.
it('keeps the text, and a selection in it, while the marks arrive', () => {
  const text = 'The first paragraph stays plain.\n\nThe tower is 330 m tall. A ticket costs 29 euros.';
  const { window: w, document: d, dom } = loadScripts([
    "static/vendor/marked/12.0.2/marked.min.js", "static/vendor/dompurify/3.5.2/dist/purify.min.js",
    "static/js/markdown-stream.js", "static/js/agent-review.js", "static/js/agent-review-panels.js"], { body: '<section><div id="answer"></div></section>', before(win) {
    win.App = { answerReader: { openContext: vi.fn(), refreshContext: vi.fn() } };
    win.renderStoredDifferenceCards = vi.fn();
  }});
  w.matchMedia = () => ({ matches: false });
  w.renderStoredConsensusClaims = vi.fn((el, data) => {
    for (const claim of data.claims) {
      const walker = d.createTreeWalker(el, w.NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const at = node.nodeValue.indexOf(claim.anchor);
        if (at < 0 || node.parentElement.closest('.cx-claim')) continue;
        const words = node.splitText(at); words.splitText(claim.anchor.length);
        const span = d.createElement('span'); span.className = 'cx-claim is-unanimous';
        words.replaceWith(span); span.append(words);
        const badge = d.createElement('button'); badge.className = 'claim-badge'; badge.textContent = '2/2'; span.after(badge);
        break;
      }
    }
  });
  const body = d.getElementById('answer');
  body.dataset.markdown = text;
  w.renderMarkdownStream(body, text);
  const [first, second] = body.querySelectorAll('p');
  const plain = first.firstChild;
  const selection = w.getSelection();
  selection.setBaseAndExtent(second.firstChild, 4, second.firstChild, 16);
  const chosen = selection.toString();
  expect(chosen).toBe('tower is 330');
  const version = { id: 1, text, hash: 'h' };
  const review = { ...snapshot(), answer_hash: 'h', versions: [version] };
  review.checks.forEach(check => { check.answer_hash = 'h'; check.differences_data.claims = [claim('The tower is 330 m tall.')]; });
  w.App.agentReview.render(body, review);
  expect([...body.querySelectorAll('.cx-claim')].map(el => el.textContent)).toEqual(['The tower is 330 m tall.']);
  expect(body.querySelector('p')).toBe(first);
  expect(plain.isConnected).toBe(true);
  expect(selection.toString()).toBe(chosen);
  dom.window.close();
});

it('leads the evidence row with a quiet agreement score of the comparison it shows', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer');
  body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.checks[0].differences_data.agreement = { score: 72, coverage_status: 'sufficient' };
  review.checks[1].differences_data.agreement = { score: 31, coverage_status: 'sufficient' };
  w.App.agentReview.render(body, review);
  const score = () => body._agentReview.querySelector(':scope > .agent-agreement');
  expect(score().textContent).toBe('72/100 agreementStrong agreement');
  expect(score().dataset.tone).toBe('calm');
  expect(score().title).toContain('not independent fact checking');
  // Switching the evidence basis switches the number with it.
  const picker = body._agentReview.querySelector('.agent-evidence-focus select');
  picker.value = 'agent-evidence:c2'; picker.dispatchEvent(new w.Event('change'));
  expect(body._agentReview.querySelectorAll('.agent-agreement')).toHaveLength(1);
  expect(score().dataset.tone).toBe('alert');
  expect(score().querySelector('.agent-agreement-level').textContent).toBe('Low agreement');
  // Too little overlap to score, or a stale check: no number at all.
  const thin = snapshot();
  thin.checks[0].differences_data.agreement = { score: 90, coverage_status: 'insufficient' };
  w.App.agentReview.render(body, thin);
  expect(score()).toBeNull();
  dom.window.close();
});
it('marks and scores the answer of a checked pasted text like any answer', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.checks[0].differences_data.agreement = { score: 72, coverage_status: 'sufficient' };
  review.passage_check = { status: 'succeeded', comparison_id: 'c1', text: 'Pasted.', claims: [] };
  w.App.agentReview.render(body, review);
  // The answer gives a verdict and the correct information: its own
  // statements are judged and shown as usual; the card covers the text.
  expect(body._agentReview.querySelector('.agent-evidence-focus select').value).toBe('agent-evidence:c1');
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(1);
  expect(body._agentReview.querySelector('.agent-agreement')).not.toBeNull();
  dom.window.close();
});
it('does not redraw an unchanged answer without claims, and draws a redrawn one again', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.comparisons = review.comparisons.slice(0, 1);
  review.checks = review.checks.slice(0, 1);
  review.checks[0].differences_data.claims = [];
  w.App.agentReview.render(body, review);
  const injected = w.injectMarkdown.mock.calls.length;
  review.comparisons[0].reason = 'Another reason';
  w.App.agentReview.render(body, review);
  expect(w.injectMarkdown.mock.calls.length).toBe(injected);
  body.textContent = 'Streamed text';
  review.comparisons[0].reason = 'Yet another reason';
  w.App.agentReview.render(body, review);
  expect(w.injectMarkdown.mock.calls.length).toBe(injected + 1);
  expect(body.textContent).toBe('Exact answer.');
  dom.window.close();
});
it('marks and scores the answer as usual when the check of the pasted text failed', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.comparisons = review.comparisons.slice(0, 1);
  review.checks = review.checks.slice(0, 1);
  review.checks[0].differences_data.agreement = { score: 72, coverage_status: 'sufficient' };
  // The server runs the answer's own checks then: they are the evidence.
  review.passage_check = { status: 'failed', comparison_id: 'c1', text: 'Pasted.', issues: [{ code: 'coverage_unavailable' }] };
  w.App.agentReview.render(body, review);
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(1);
  expect(body._agentReview.querySelector('.agent-agreement')).not.toBeNull();
  dom.window.close();
});
it('puts the inline model row of an earlier turn above the card of a checked text', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  body.classList.add('thread-history-answer-body');
  const card = d.createElement('section'); body.before(card); body._passageCard = card;
  w.App.agentReview.render(body, snapshot());
  expect(card.previousElementSibling.classList.contains('agent-history-models')).toBe(true);
  expect(card.nextElementSibling).toBe(body);
  dom.window.close();
});
it('explains a comparison whose answer check was skipped because it checked a pasted text', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.comparisons = review.comparisons.slice(0, 1);
  review.checks = [{ comparison_id: 'c1', basis_hash: 'b1', answer_hash: 'answer-hash', status: 'succeeded',
    differences_data: null, issues: [], skipped: 'passage_checked' }];
  review.passage_check = { status: 'succeeded', comparison_id: 'c1', text: 'Pasted.', claims: [] };
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, review, body.dataset.markdown);
  w.App.agentReview.render(body, review);
  const note = 'Your text was checked sentence by sentence; the result is shown above the answer.';
  expect(details.querySelector('.agent-activity-check').textContent).toBe(note);
  expect(details.textContent).not.toContain('Partly checked');
  const status = body._agentReview.querySelector('.agent-review-status');
  expect(status.dataset.state).toBe('succeeded');
  expect(w.renderStoredConsensusClaims).not.toHaveBeenCalled();
  const context = w.App.agentReview.contextFor(review, 'c1');
  const panel = context.renderPanel('differences');
  expect(panel.textContent).toContain(note);
  expect(panel.textContent).not.toContain('no completed check');
  expect(panel.textContent).not.toMatch(/did not complete|pending/);
  dom.window.close();
});
it('opens a turn saved with a skipped answer check on the comparison that has marks', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.checks[0] = { ...review.checks[0], differences_data: null, skipped: 'passage_checked' };
  review.passage_check = { status: 'succeeded', comparison_id: 'c1', text: 'Pasted.', claims: [] };
  w.App.agentReview.render(body, review);
  expect(body._agentReview.querySelector('.agent-evidence-focus select').value).toBe('agent-evidence:c2');
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(1);
  dom.window.close();
});
it('offers no Sources link when the answer has no source', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  for (const comparison of review.comparisons) for (const answer of comparison.answers) delete answer.sources;
  w.App.agentReview.render(body, review);
  expect([...body._agentReview.querySelectorAll('[data-section]')].map(b => b.dataset.section)).toEqual(['differences', 'answers']);
  dom.window.close();
});
it('puts the inline model row of an earlier turn beside its "Thought for" line', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  body.classList.add('thread-history-answer-body');
  const activity = d.createElement('div');
  activity.innerHTML = '<details class="agent-activity"><summary><span class="agent-activity-title">Thought for 29s</span></summary></details>';
  body.before(activity);
  const toggled = vi.fn(); activity.querySelector('summary').addEventListener('click', toggled);
  w.App.agentReview.render(body, snapshot());
  const models = activity.querySelector('summary > .agent-history-models');
  expect(models).not.toBeNull();
  expect(models.tagName).toBe('SPAN');
  expect(body.previousElementSibling).toBe(activity);
  // A mark opens its answer; the activity stays as it is.
  models.querySelector('button').click();
  expect(toggled).not.toHaveBeenCalled();
  // A second render keeps one row.
  w.App.agentReview.render(body, { ...snapshot(), status: 'succeeded' });
  expect(activity.querySelectorAll('.agent-history-models').length).toBe(1);
  dom.window.close();
});
it('says calmly that the answer check was off for a saved answer and offers answers and sources, no review', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.status = 'off';
  review.versions[0].status = 'off';
  review.checks = review.checks.map(check => ({ ...check, status: 'off', differences_data: null }));
  // A model without an answer is listed, but no check "uses the remaining answers".
  review.comparisons[0].failed_models = [{ label: 'Claude', model: 'anthropic/claude', failure: { code: 'provider_timeout' } }];
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, review, body.dataset.markdown);
  w.App.agentReview.render(body, review);
  // No line under the answer: the reader switched the check off and the
  // activity says so; "off" under every answer read like a warning.
  const status = body._agentReview.querySelector('.agent-review-status');
  expect(status.dataset.state).toBe('off');
  expect(status.textContent).toBe('');
  expect(status.hidden).toBe(true);
  expect(status.title).not.toMatch(/the check uses/);
  const panel = w.App.agentReview.contextFor(review, 'c1').renderPanel('answers');
  expect(panel.textContent).toContain('Claude: no answer, the provider stopped responding.');
  expect(panel.textContent).not.toMatch(/the check uses|could not/);
  // No marks, no score, no review tab: only answers and sources.
  expect(w.renderStoredConsensusClaims).not.toHaveBeenCalled();
  expect(body._agentReview.querySelector('.agent-agreement')).toBeNull();
  expect([...body._agentReview.querySelectorAll('[data-section]')].map(b => b.dataset.section)).toEqual(['answers', 'sources']);
  const context = w.App.agentReview.contextFor(review, 'c1');
  expect(context.sections).toEqual(['answers', 'sources']);
  expect(details.querySelector('.agent-activity-check').textContent).toBe('Answer check off');
  expect(details.textContent).not.toMatch(/could not|Partly checked|pending/);
  expect([...details.querySelectorAll('.agent-activity-insight-actions button')].map(b => b.textContent))
    .toEqual(['Read model answers', 'Explore sources', 'Read model answers', 'Explore sources']);
  // A run that failed after the answer was fixed needs no note: nothing was left unchecked by accident.
  expect(w.App.agentReview.failureNote({error: 'failed'}, review, 'Exact answer.')).toBe('');
  dom.window.close();
});
it('keeps the comparison cards and their buttons while the answer streams and model answers grow', () => {
  // Rebuilding them on every 100-ms tick swallowed clicks.
  const {window: w, document: d, dom} = setup();
  const details = d.createElement('div');
  const review = snapshot();
  w.App.agentReview.renderActivity(details, review, 'Exact');
  const card = details.querySelector('.agent-activity-insight');
  const button = details.querySelector('button');
  const grown = structuredClone(review);
  grown.comparisons[0].answers[0].text += ' And a few more words.';
  grown.checks[0].differences_data.claims.push({ anchor: 'another claim' });
  w.App.agentReview.renderActivity(details, grown, 'Exact answer');
  expect(details.querySelector('.agent-activity-insight')).toBe(card);
  expect(details.querySelector('button')).toBe(button);
  // A click still opens the newest review's evidence.
  const body = d.getElementById('answer');
  body.dataset.markdown = 'Exact answer';
  w.App.agentReview.render(body, grown);
  button.click();
  expect(w.App.answerReader.openContext).toHaveBeenLastCalledWith(expect.objectContaining({key:'agent-evidence:c1'}),
    expect.objectContaining({section:'answers'}));
  // What the cards say rebuilds them: the answer reaching its checked version,
  // a comparison that runs again.
  w.App.agentReview.renderActivity(details, grown, 'Exact answer.');
  expect(details.querySelector('.agent-activity-insight')).not.toBe(card);
  const running = structuredClone(grown);
  running.comparisons[1].status = 'running';
  w.App.agentReview.renderActivity(details, running, 'Exact answer.');
  expect(details.textContent).toContain('Comparison 2 · Collecting answers…');
  dom.window.close();
});
it('skips a second Markdown parse for prose and keeps explicit and automatic web links', () => {
  const {window: w, document: d} = setup();
  const parse = vi.fn(text => marked.parse(text));
  w.marked = { parse };
  const body = d.getElementById('answer');
  body.dataset.markdown = '1. **Start.** Buy the ticket.\n2. **Next.** Take the train.';
  w.App.agentReview.render(body, null);
  expect(parse).not.toHaveBeenCalled();
  const review = snapshot();
  review.comparisons[0].answers = [
    {text: 'See www.example.com/times'},
    {text: 'Details at https://example.com/prices'},
    {text: '[Bookings](https://example.com/book)'},
    {text: '<a href="https://example.com/help">Help</a>'},
  ];
  w.App.agentReview.render(body, review);
  const answers = w.App.agentReview.contextFor(review, 'c1').answers;
  expect(answers.map(answer => answer.sources[0]?.url)).toEqual([
    'http://www.example.com/times', 'https://example.com/prices', 'https://example.com/book', 'https://example.com/help',
  ]);
});

it('parses each answer text for its links once, not on every render', () => {
  // Opening a chat ran marked and DOMPurify over every model answer again
  // for each render and review update.
  const {window: w, document: d, dom} = setup();
  const parse = vi.fn(text => marked.parse(text));
  w.marked = { parse };
  const body = d.getElementById('answer');
  body.dataset.markdown = 'Exact answer.';
  const review = snapshot();
  review.comparisons[0].answers[0].text = 'See [the report](https://example.org/report).';
  w.App.agentReview.render(body, review);
  const texts = parse.mock.calls.map(([text]) => text);
  expect(texts.length).toBe(new Set(texts).size);
  w.App.agentReview.render(body, structuredClone(review));
  expect(parse).toHaveBeenCalledTimes(texts.length);
  // The cached links are the same sources as before.
  const context = w.App.agentReview.contextFor(review, 'c1');
  expect(context.answers[0].sources.map(s => s.url)).toContain('https://example.org/report');
  dom.window.close();
});

// --- Audit instead of comparison ---------------------------------------------------
function auditReview(status = 'partial') {
  return { mode: 'audit', status, answer_version: 1, answer_hash: 'audit-hash', comparisons: [],
    versions: [{ id: 1, text: 'Exact answer.', hash: 'audit-hash', status, comparison_ids: [] }],
    audit: { reviewers: [
      { provider: 'openai', provider_label: 'OpenAI', model: { label: 'GPT', model: 'openai/gpt' }, status: 'completed', marks: 2 },
      { provider: 'anthropic', provider_label: 'Anthropic', model: { label: 'Claude' }, status: 'completed', marks: 0 },
      { provider: 'google', provider_label: 'Gemini', model: { label: 'Gemini' }, status: 'failed', failure: { code: 'review_unreadable' } }],
      claims: [{ anchor: 'Exact answer.', kind: 'wrong', audit: true, agree: [], dissent: [
        { model: 'OpenAI', kind: 'wrong', note: 'It is not exact.', source: 'https://example.org/proof', target: 'Exact' }] }],
      unplaced: [{ model: 'OpenAI', kind: 'incomplete', note: 'Missing context.', quote: 'Elsewhere' }],
      issues: [{ code: 'reviewers_unavailable', count: 1 }] } };
}
// The reviewers are in their final rounds and none is through: the saved
// review holds no marks yet (agent_audit.AnswerAudit._show_early).
function waitingReview() {
  const review = auditReview('running');
  review.audit = { reviewers: review.audit.reviewers.map(reviewer => ({ provider: reviewer.provider,
    provider_label: reviewer.provider_label, model: reviewer.model, status: 'running' })) };
  return review;
}
// One reviewer's final round is in, with what it found; the others still review.
function earlyReview() {
  const review = auditReview('running');
  review.audit.reviewers = review.audit.reviewers.map((reviewer, index) => index === 0 ? reviewer
    : { provider: reviewer.provider, provider_label: reviewer.provider_label, model: reviewer.model, status: 'running' });
  delete review.audit.issues;
  return review;
}
function substantialReview() {
  const review = earlyReview();
  const sentence = "The two factories produced the same number of parts per hour.";
  review.versions[0].text = sentence + " The totals are given over separate reporting periods.".repeat(4);
  const claim = review.audit.claims[0];
  claim.anchor = sentence;
  Object.assign(claim.dissent[0], { target: sentence, check_question: "How many parts per hour did each factory make?" });
  return review;
}

it("keeps a short answer without objections on a single quiet status", () => {
  vi.useFakeTimers();
  const { window: w, document: d, dom } = setup();
  const body = d.getElementById("answer"), review = waitingReview();
  body.dataset.markdown = review.versions[0].text = "42";
  const evidence = { ended: false, liveId: "turn" };
  w.App.agentReview.render(body, review, evidence);
  const status = d.querySelector(".agent-review-status");
  expect(status.textContent).toBe("Reviewing the answer…");
  Object.assign(review.audit.reviewers[0], { status: "completed", marks: 0 });
  w.App.agentReview.render(body, review, evidence);
  vi.advanceTimersByTime(9000);
  expect(status.textContent).toBe("Reviewing the answer…");
  expect(d.querySelector(".is-review-focus")).toBeNull();
  vi.useRealTimers();
  dom.window.close();
});

it("waits for a sustained check of the exact answer, then shows one question, never the verdict", () => {
  vi.useFakeTimers();
  const { window: w, document: d, dom } = setup();
  const body = d.getElementById("answer"), review = substantialReview();
  const evidence = { ended: false, liveId: "turn" };
  body.dataset.markdown = review.versions[0].text;
  w.App.agentReview.render(body, review, evidence);
  const status = d.querySelector(".agent-review-status");
  vi.advanceTimersByTime(5999);
  expect(status.textContent).toBe("1 of 3 reviews in");
  vi.advanceTimersByTime(2);
  expect(status.textContent).toBe("Under review · How many parts per hour did each factory make?");
  expect(status.textContent).not.toContain("It is not exact");
  w.App.agentReview.render(body, { ...review, status: "succeeded" }, { ended: true });
  expect(status.classList.contains("is-review-focus")).toBe(false);
  expect(status.textContent).not.toContain("parts per hour");
  vi.useRealTimers();
  dom.window.close();
});

it("keeps the review clock across the frame between the last reviewer and the correction", () => {
  vi.useFakeTimers();
  const { window: w, document: d, dom } = setup();
  vi.spyOn(w.performance, "now").mockImplementation(() => Date.now());
  const body = d.getElementById("answer"), review = substantialReview();
  body.dataset.markdown = review.versions[0].text;
  const render = () => w.App.agentReview.render(body, review, { ended: false, liveId: "turn" });
  const claims = review.audit.claims;
  review.audit.claims = [];
  review.audit.feedback = { status: "live", findings: [] };
  render();
  vi.advanceTimersByTime(7000);
  review.status = "succeeded";
  claims[0].dissent[0].finding = "s1";
  review.audit.claims = claims;
  render();
  review.audit.feedback = { status: "checking", findings: [{ id: "s1", on: "answer", state: "checking" }] };
  render();
  vi.advanceTimersByTime(1499);
  expect(d.querySelector(".is-review-focus")).toBeNull();
  vi.advanceTimersByTime(2);
  expect(d.querySelector(".is-review-focus")?.textContent).toContain("parts per hour");
  vi.useRealTimers();
  dom.window.close();
});

it.each(["short", "quick", "alone", "history", "stale", "unplaced", "no marks", "changed"])(
  "keeps the review quiet for %s", reason => {
    vi.useFakeTimers();
    const { window: w, document: d, dom } = setup();
    const body = d.getElementById("answer"), review = substantialReview();
    const mark = review.audit.claims[0].dissent[0];
    if (reason === "short") review.versions[0].text = mark.target;
    if (reason === "alone") mark.kind = "doubtful";
    if (reason === "unplaced") mark.target = "Missing from the answer.";
    if (reason === "no marks") review.audit.claims = [];
    body.dataset.markdown = review.versions[0].text;
    w.App.agentReview.render(body, review, { ended: false, liveId: reason === "history" ? null : "turn" });
    if (reason === "quick") w.App.agentReview.render(body, { ...review, status: "succeeded" }, { ended: true });
    if (reason === "changed") body.dataset.markdown = "A different answer.";
    if (reason === "stale") w.App.agentReview.render(body, review, { ended: false });
    vi.advanceTimersByTime(20000);
    expect(d.querySelector(".is-review-focus")).toBeNull();
    vi.useRealTimers();
    dom.window.close();
  });

it("can name a confirmed passage without a generated question and requires independent voices", () => {
  vi.useFakeTimers();
  const { window: w, document: d, dom } = setup();
  const body = d.getElementById("answer"), review = substantialReview();
  const evidence = { ended: false, liveId: "turn" };
  body.dataset.markdown = review.versions[0].text;
  vi.spyOn(w.performance, "now").mockImplementation(() => Date.now());
  const marks = review.audit.claims[0].dissent;
  Object.assign(marks[0], { kind: "doubtful", check_question: undefined });
  marks.push({ ...marks[0] });
  w.App.agentReview.render(body, review, evidence);
  vi.advanceTimersByTime(10000);
  expect(d.querySelector(".is-review-focus")).toBeNull();
  marks[1].model = "Anthropic";
  review.audit.reviewers[1].status = "completed";
  w.App.agentReview.render(body, review, evidence);
  vi.advanceTimersByTime(1600);
  expect(d.querySelector(".is-review-focus")?.textContent).toContain(marks[0].target);
  vi.useRealTimers();
  dom.window.close();
});

it('marks a reviewed answer with its reviewers\' notes, without a score or differences', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = auditReview();
  w.App.agentReview.render(body, review, { sources: [{ url: 'https://example.org', title: 'Source' }], question: 'Q', key: 't1' });
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  expect(w.renderStoredAuditMarks.mock.calls[0][1]).toBe(review.audit);
  expect(w.renderStoredConsensusClaims).not.toHaveBeenCalled();
  expect(w.renderStoredDifferenceCards).not.toHaveBeenCalled();
  expect(d.querySelector('.agent-agreement')).toBeNull();
  // A partial review: a quiet word at the end of the row, no line of its own.
  const status = d.querySelector('.agent-review > .agent-review-status');
  expect(status.textContent).toBe('2 of 3 reviewed');
  expect(status.classList.contains('visually-hidden')).toBe(false);
  const buttons = [...d.querySelectorAll('.agent-evidence-link')];
  expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual(['2 notes', '1 source']);
  // The reviewers' own glyph, not the comparison's fork.
  expect(buttons[0].dataset.glyph).toBe('notes');
  expect(buttons[0].querySelector('.agent-evidence-icon path').getAttribute('d')).toBeTruthy();
  buttons[0].click();
  const [context, options] = w.App.answerReader.openContext.mock.calls.at(-1);
  expect(options.section).toBe('differences');
  expect(context.sections).toEqual(['differences', 'sources']);
  expect(context.labels).toEqual({ differences: 'Notes' });
  const panel = context.renderPanel('differences');
  expect(panel.textContent).toContain('Unmarked text means no objection, not confirmed.');
  expect(panel.textContent).toContain('It is not exact.');
  expect(panel.textContent).toContain('Missing context.');
  expect(panel.textContent).toContain('No objections from Claude.');
  expect(panel.textContent).toContain('No review from Gemini: its review could not be read.');
  // The tally in the order of seriousness, one phrase each.
  expect([...panel.querySelectorAll('.agent-audit-tally > span')].map(span => span.textContent)).toEqual(['1 wrong', '1 incomplete']);
  expect(panel.querySelector('a.agent-audit-source').href).toBe('https://example.org/proof');
  // Opening the notes from a mark's card leads to the same panel.
  w.renderStoredAuditMarks.mock.calls[0][2].openNotes();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[1].section).toBe('differences');
  dom.window.close();
});
it('names a reviewer that called a tool or replied empty, never as a provider failure', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = auditReview();
  review.audit.reviewers[1] = { ...review.audit.reviewers[1], status: 'failed', failure: { code: 'review_empty' } };
  review.audit.reviewers[2].failure = { code: 'review_tool_calls' };
  // A crash or the reaper ended the run while it reviewed (agent_runs.finish_run).
  review.audit.reviewers.push({ provider: 'x-ai', provider_label: 'Grok', model: { label: 'Grok' }, status: 'failed',
    failure: { code: 'run_interrupted' } });
  w.App.agentReview.render(body, review, { sources: [], question: 'Q', key: 't1' });
  d.querySelector('.agent-evidence-link').click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.textContent).toContain('No review from Claude: its reply was empty.');
  expect(panel.textContent).toContain('No review from Gemini: it called a tool instead of giving its review.');
  expect(panel.textContent).toContain('No review from Grok: the answer was interrupted.');
  dom.window.close();
});
// The live run asks for the reveal while its reviewers work (agent-chat.js
// revealMarks): their marks stroke on once they are in.
it('strokes the reviewers\' marks on when a live answer is first reviewed', () => {
  vi.useFakeTimers();
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  w.matchMedia = () => ({ matches: false });
  w.renderStoredAuditMarks = vi.fn(el => { el.innerHTML = '<span class="cx-claim is-audit is-major">Exact answer.</span>'; });
  w.App.agentReview.render(body, waitingReview(), { reveal: true });
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  w.App.agentReview.render(body, auditReview('succeeded'), { reveal: true });
  expect(body.classList.contains('is-marks-revealing')).toBe(true);
  vi.runAllTimers();
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  vi.useRealTimers();
  dom.window.close();
});
// A reviewer that finishes later adds its marks to those on the page: only
// the new ones stroke on, the first reviewer's stand as they are.
it('strokes on only the marks a later reviewer adds', () => {
  vi.useFakeTimers();
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'First. Second.';
  w.matchMedia = () => ({ matches: false });
  const review = (status, count) => {
    const base = status === 'running' ? earlyReview() : auditReview(status);
    for (const version of base.versions) version.text = 'First. Second.';
    base.audit.claims = ['First.', 'Second.'].slice(0, count).map(anchor => ({ anchor, kind: 'wrong', audit: true, agree: [],
      dissent: [{ model: 'OpenAI', kind: 'wrong', note: `About ${anchor}`, target: anchor }] }));
    return base;
  };
  w.renderStoredAuditMarks = vi.fn((el, audit) => {
    el.innerHTML = audit.claims.map(claim => `<span class="cx-claim is-audit is-major">${claim.anchor}</span>`).join(' ');
  });
  const delay = el => parseInt(el.style.getPropertyValue('--cx-reveal-delay'), 10);
  // The page's clock (fake timers do not move the window's own).
  let clock = 1000;
  Object.defineProperty(w.performance, 'now', { value: () => clock, configurable: true });
  // The first reviewer is through while the others still review: its mark strokes on.
  w.App.agentReview.render(body, review('running', 1), { reveal: true });
  expect(body.classList.contains('is-marks-revealing')).toBe(true);
  expect(delay(body.querySelector('.cx-claim'))).toBe(0);
  vi.runAllTimers();
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  // The review ends with one more mark: it strokes on, the first one does not again.
  clock += 5000;
  w.App.agentReview.render(body, review('succeeded', 2), { reveal: true });
  const [first, second] = body.querySelectorAll('.cx-claim');
  expect(body.classList.contains('is-marks-revealing')).toBe(true);
  expect(delay(first)).toBeLessThan(-900);
  expect(delay(second)).toBe(0);
  vi.runAllTimers();
  // The same marks again (the run's end renders once more): nothing moves.
  clock += 5000;
  w.App.agentReview.render(body, { ...review('succeeded', 2) }, { reveal: true, key: 'again' });
  expect(body.classList.contains('is-marks-revealing')).toBe(false);
  vi.useRealTimers();
  dom.window.close();
});
// The answer stays still while it is reviewed; the reviewers'
// marks stand before "Reviewing the answer…", each at work until its final
// round is in.
it('shows each reviewer at work before the word while the review runs, and nothing of it once it ended', () => {
  const {window: w, document: d, dom} = setup();
  w.App.createModelMark = model => { const mark = d.createElement('img'); mark.alt = model.label; return mark; };
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const running = auditReview('running');
  running.audit.reviewers = running.audit.reviewers.map((reviewer, index) => ({ ...reviewer,
    status: index === 0 ? 'running' : index === 1 ? 'completed' : 'failed' }));
  w.App.agentReview.render(body, running);
  const row = d.querySelector('.agent-review');
  const marks = row.querySelector('.agent-review-reviewers');
  expect([marks.hidden, marks.getAttribute('aria-hidden')]).toEqual([false, 'true']);
  expect(marks.nextElementSibling).toBe(row.querySelector('.agent-review-status'));
  expect([...marks.children].map(mark => [mark.dataset.reviewer, mark.dataset.state])).toEqual([
    ['openai', 'working'], ['anthropic', 'done'], ['google', 'failed']]);
  const first = marks.children[0];
  // The next frame moves a mark on; it is the same element, never a new one.
  running.audit.reviewers[0] = { ...running.audit.reviewers[0], status: 'completed' };
  w.App.agentReview.render(body, { ...running, audit: { ...running.audit } });
  expect(marks.children[0]).toBe(first);
  expect(first.dataset.state).toBe('done');
  w.App.agentReview.render(body, auditReview('succeeded'));
  expect(marks.hidden).toBe(true);
  dom.window.close();
});
// A reviewer's marks show as soon as its final round is in; the others'
// join them (agent_audit.AnswerAudit._show_early). The row keeps saying that
// the review goes on, and the notes so far can be read.
it('shows a finished reviewer\'s marks and notes while the others still review', () => {
  const {window: w, document: d, dom} = setup();
  w.App.createModelMark = model => { const mark = d.createElement('img'); mark.alt = model.label; return mark; };
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const early = earlyReview();
  w.App.agentReview.render(body, early, { question: 'Q', key: 't1' });
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  expect(w.renderStoredAuditMarks.mock.calls[0][1]).toBe(early.audit);
  const row = d.querySelector('.agent-review');
  const status = row.querySelector('.agent-review-status');
  expect([status.textContent, status.dataset.state]).toEqual(['1 of 3 reviews in', 'running']);
  expect([...row.querySelectorAll('.agent-review-reviewer')].map(mark => mark.dataset.state)).toEqual(['done', 'working', 'working']);
  const notes = row.querySelector('.agent-evidence-link');
  expect([notes.disabled, notes.classList.contains('is-pending'), notes.textContent]).toEqual([false, false, 'Notes2']);
  notes.click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.textContent).toContain('It is not exact.');
  // Who has no final round yet is at work, not missing.
  expect(panel.textContent).toContain('Still reviewing: Claude, Gemini.');
  expect(panel.textContent).not.toContain('No review from');
  // The review ends: the same row, the marks of every reviewer.
  w.App.agentReview.render(body, auditReview('succeeded'), { question: 'Q', key: 't1' });
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(2);
  expect(d.querySelector('.agent-review')).toBe(row);
  expect(row.querySelector('.agent-review-reviewers').hidden).toBe(true);
  dom.window.close();
});
it('waits with the marks until a reviewer is done, and never marks another text', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  w.App.agentReview.render(body, waitingReview());
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  // The row stands while the reviewers work, as it will: Notes waiting in
  // grey, the state where Watch and Share will stand.
  const row = d.querySelector('.agent-review');
  expect(row.hidden).toBe(false);
  const waiting = row.querySelector('.agent-evidence-link');
  expect([waiting.disabled, waiting.classList.contains('is-pending'), waiting.textContent]).toEqual([true, true, 'Notes']);
  const status = row.querySelector('.agent-review-status');
  expect(status.textContent).toBe('Reviewing the answer…');
  body.dataset.markdown = 'Changed answer.';
  w.App.agentReview.render(body, auditReview('succeeded'));
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  expect(row.hidden).toBe(true);
  body.dataset.markdown = 'Exact answer.';
  w.App.agentReview.render(body, auditReview('succeeded'));
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  // The same live region says the result, for screen readers only.
  expect(row.querySelector('.agent-review-status')).toBe(status);
  expect(status.textContent).toBe('Review finished: 2 notes');
  expect([status.hidden, status.classList.contains('visually-hidden')]).toEqual([false, true]);
  dom.window.close();
});
it('shows the review in the duration disclosure and opens its notes', () => {
  const {window: w, document: d, dom} = setup();
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, waitingReview(), 'Exact answer.');
  expect(details.textContent).toContain('Reviewing the answer…');
  // "Read the notes" holds its place, hidden and disabled, so the open
  // history does not grow under the arriving marks.
  const reserved = details.querySelector('.agent-activity-insight-actions.is-reserved');
  expect(reserved.getAttribute('aria-hidden')).toBe('true');
  expect(reserved.querySelector('button').disabled).toBe(true);
  // A reviewer is through with notes: they can be read in that place while
  // the others still review.
  w.App.agentReview.renderActivity(details, earlyReview(), 'Exact answer.');
  expect(details.textContent).toContain('1 of 3 reviews in');
  expect(details.querySelector('.is-reserved')).toBeNull();
  expect(details.querySelector('.agent-activity-insight-actions button').disabled).toBe(false);
  w.App.agentReview.renderActivity(details, auditReview(), 'Exact answer.');
  expect(details.querySelector('.is-reserved')).toBeNull();
  // One line: who reviewed, not a label and a list.
  expect(details.textContent).toContain('Reviewed by GPT, Claude, Gemini');
  expect(details.textContent).not.toContain('Review · ');
  expect(details.textContent).toContain('No review: Gemini');
  // The row's number, and no second count beside it.
  expect(details.querySelector('.agent-activity-check').textContent).toBe('2 notes');
  expect(details.querySelector('button .agent-evidence-icon')).not.toBeNull();
  // The account's own instructions were in the reviewers' prompt: the
  // details say so, and only then.
  expect(details.querySelector('.agent-activity-instructed')).toBeNull();
  const instructed = auditReview();
  instructed.audit.instructed = true;
  w.App.agentReview.renderActivity(details, instructed, 'Exact answer.');
  expect(details.querySelector('.agent-activity-instructed').textContent).toBe('The reviewers had your instructions.');
  details.querySelector('button').click();
  const [context, options] = w.App.answerReader.openContext.mock.calls.at(-1);
  expect(context.key).toBe('agent-audit:audit-hash');
  expect(options.section).toBe('differences');
  dom.window.close();
});
// compare_models in audit mode: the models the agent asked
// advise it, no judge checks their answers, the reviewers review the answer.
function advisedReview(status = 'succeeded') {
  const review = auditReview(status);
  review.comparisons = [{ id: 'c1', basis_hash: 'b1', question: 'How tall is the tower?', status: 'partial',
    answers: [
      { provider: 'openai', provider_label: 'OpenAI', model: { label: 'GPT', model: 'openai/gpt' }, text: '330 metres.',
        sources: [{ url: 'https://example.org/tower', title: 'Tower' }] },
      { provider: 'anthropic', provider_label: 'Anthropic', model: { label: 'Claude' }, text: '324 metres.', sources: [] }],
    failed_models: [{ label: 'Gemini', model: 'google/gemini', failure: { code: 'output_limit' }, partial_text: 'It is about' }] }];
  review.versions[0].comparison_ids = ['c1'];
  return review;
}
it('offers the answers of the models the agent asked beside the notes, without a check', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = advisedReview();
  w.App.agentReview.render(body, review, { sources: [{ url: 'https://example.org', title: 'Source' }], question: 'Q', key: 't1' });
  // The reviewers' marks, no judge's and no score.
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  expect(w.renderStoredConsensusClaims).not.toHaveBeenCalled();
  expect(d.querySelector('.agent-agreement')).toBeNull();
  const buttons = [...d.querySelectorAll('.agent-evidence-link')];
  // The turn's sources include the pages the answers cite (agent_runs.agent_sources).
  expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual(['2 notes', '2 answers', '2 sources']);
  buttons[1].click();
  const [context, options] = w.App.answerReader.openContext.mock.calls.at(-1);
  expect(options.section).toBe('answers');
  expect([context.key, context.check, context.sections]).toEqual(['agent-evidence:c1', undefined, ['answers', 'sources']]);
  expect(context.answers.map(a => [a.label, a.status, a.text])).toEqual([
    ['GPT', 'complete', '330 metres.'], ['Claude', 'complete', '324 metres.'], ['Gemini', 'incomplete', 'It is about']]);
  expect(context.answers[2].error).toBe(
    'Stopped before it finished: it used its whole output allowance before finishing. Not used for the answer.');
  expect(context.renderPanel('sources').querySelectorAll('li')).toHaveLength(2);
  // The agent panel opens a model's answer under the comparison's key, as in comparison mode.
  expect(w.App.agentReview.contextFor(null, 'c1')).toBe(context);
  // The notes keep their own context, under their turn.
  buttons[0].click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[0].key).toBe('agent-audit:t1:audit-hash');
  dom.window.close();
});
it('keeps an audit turn stopped before its answer in the audit row, with the answers the agent asked for', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = '';
  // Stopped after the models answered, before the answer: no version, no notes.
  const stopped = { ...advisedReview('cancelled'), versions: [], audit: { reviewers: auditReview().audit.reviewers } };
  w.App.agentReview.render(body, stopped, { key: 't1', question: 'Q' });
  const row = d.querySelector('.agent-review');
  expect([row.hidden, row.classList.contains('is-audit')]).toEqual([false, true]);
  // Never the comparison mode's check row ("Review", "Answer check stopped").
  expect([...row.querySelectorAll('.agent-evidence-link')].map(b => b.dataset.section)).toEqual(['answers', 'sources']);
  expect(row.textContent).not.toContain('Answer check');
  expect(w.renderStoredConsensusClaims).not.toHaveBeenCalled();
  dom.window.close();
});
it('never shows the comparison mode\'s check row for an audit turn stopped before any model answered', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = '';
  const audit = { reviewers: [{ provider: 'openai', provider_label: 'OpenAI', model: { label: 'GPT' }, status: 'cancelled' }],
    claims: [], unplaced: [], process: [] };
  for (const [status, comparison] of [
    // Live, right after Stop: the comparison still says running.
    ['cancelled', { status: 'running', failed_models: [], pending_models: [{ label: 'GPT' }] }],
    // Saved: the server ended the comparison and named the stopped models.
    ['cancelled', { status: 'cancelled', failed_models: [{ model: 'gpt', label: 'GPT', failure: { code: 'stopped' } }] }],
    ['missing', { status: 'failed', failed_models: [{ model: 'gpt', label: 'GPT', failure: { code: 'provider_timeout' } }] }],
  ]) {
    body._agentReview?.remove(); body._agentReview = null;
    const review = { version: 1, mode: 'audit', status, answer_version: 0, answer_hash: '', versions: [], audit,
      comparisons: [{ id: 'c1', question: 'Heat pump?', asked: ['openai'], answers: [], ...comparison }] };
    w.App.agentReview.render(body, review, { sources: [{ url: 'https://example.org', title: 'Source' }], key: 't1', question: 'Q' });
    const row = d.querySelector('.agent-review');
    expect(row.textContent).not.toMatch(/Answer check|Not checked/);
    expect([...row.querySelectorAll('.agent-evidence-link')].map(b => b.dataset.section)).toEqual(['sources']);
  }
  dom.window.close();
});
it('opens the first comparison that has answers', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = advisedReview();
  review.comparisons.unshift({ id: 'c0', question: 'First try', status: 'failed', answers: [],
    failed_models: [{ label: 'GPT', model: 'openai/gpt', failure: { code: 'provider_timeout' } }] });
  w.App.agentReview.render(body, review, { sources: [], question: 'Q', key: 't1' });
  d.querySelector('.agent-evidence-link[data-section="answers"]').click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[0].key).toBe('agent-evidence:c1');
  dom.window.close();
});
it('lets the activity open the row\'s context, with the turn\'s sources, after an equal review arrives', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const evidence = { sources: [{ url: 'https://example.org/a', title: 'A' }, { url: 'https://example.org/b', title: 'B' }],
    question: 'Q', key: 't1' };
  w.App.agentReview.render(body, advisedReview(), evidence);
  // The run's end: the same review as a new object.
  const saved = advisedReview();
  w.App.agentReview.render(body, saved, evidence);
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, saved, 'Exact answer.');
  details.querySelector('.agent-activity-insight button').click();
  const context = w.App.answerReader.openContext.mock.calls.at(-1)[0];
  expect(context.key).toBe('agent-evidence:c1');
  expect(context.renderPanel('sources').querySelectorAll('li')).toHaveLength(3);
  dom.window.close();
});
it('lists the comparisons of an audit turn before its review, with their answers to read', () => {
  const {window: w, document: d, dom} = setup();
  const details = d.createElement('div');
  const running = auditReview('running');
  running.comparisons = [{ id: 'c1', status: 'running', question: 'How tall is the tower?', answers: [] }];
  w.App.agentReview.renderActivity(details, running, '');
  expect(details.hidden).toBe(false);
  expect(details.textContent).toContain('Comparison 1 · Collecting answers…');
  expect(details.textContent).toContain('Waiting for independent model answers.');
  const waiting = [...details.querySelectorAll('button')].find(b => b.textContent === 'Read model answers');
  expect(waiting.disabled).toBe(true);
  const review = advisedReview();
  w.App.agentReview.renderActivity(details, review, 'Exact answer.');
  const cards = [...details.querySelectorAll('.agent-activity-insight')];
  expect(cards).toHaveLength(2);
  expect(cards[0].textContent).toContain('Comparison 1 · 2 model answers');
  expect(cards[0].textContent).toContain('Models: GPT, Claude');
  expect(cards[0].textContent).toContain('Stopped before finishing: Gemini (kept as incomplete)');
  // No check: neither its status nor its review to explore.
  expect(cards[0].querySelector('.agent-activity-check')).toBeNull();
  expect(cards[0].textContent).not.toContain('Explore');
  expect(cards[1].textContent).toContain('Reviewed by GPT, Claude, Gemini');
  // Before the answer's row exists: the button builds the comparison's context.
  cards[0].querySelector('button').click();
  expect(w.App.answerReader.openContext).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'agent-evidence:c1' }),
    expect.objectContaining({ section: 'answers' }));
  dom.window.close();
});
it('counts and lists a mark over several sentences once', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = auditReview('succeeded');
  const note = { model: 'OpenAI', kind: 'doubtful', note: 'Both sentences.', mark: 7 };
  review.audit.claims = [
    { anchor: 'First one.', kind: 'doubtful', audit: true, agree: [], dissent: [{ ...note, target: 'First one.' }] },
    { anchor: 'Second one.', kind: 'doubtful', audit: true, agree: [], dissent: [{ ...note, target: 'Second' }] }];
  review.audit.unplaced = [];
  w.App.agentReview.render(body, review);
  const buttons = [...d.querySelectorAll('.agent-evidence-link')];
  expect(buttons[0].getAttribute('aria-label')).toBe('1 note');
  buttons[0].click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect([...panel.querySelectorAll('.agent-audit-passage')].map(n => n.querySelector('q').textContent)).toEqual(['First one. Second']);
  expect(panel.querySelectorAll('.agent-audit-note')).toHaveLength(1);
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, review, 'Exact answer.');
  expect(details.querySelector('.agent-activity-check').textContent).toBe('1 note');
  dom.window.close();
});
it('lists the notes on the work with their log entry, also those of a failed final round', () => {
  const {window: w, document: d, dom} = setup();
  w.App.agentWorkLog = { KINDS: { step: 'Step', tool: 'Tool' } };
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const review = auditReview();
  review.audit.process = [
    { model: 'OpenAI', kind: 'doubtful', note: 'The lookup names no source.', entry: 9, entry_kind: 'tool',
      entry_name: 'read_source', mark: 3 },
    { model: 'Gemini', kind: 'wrong', note: 'The step skipped the file.', entry: 4, entry_kind: 'step',
      entry_name: 'openai/gpt', mark: 4, live: true }];
  w.App.agentReview.render(body, review);
  const buttons = [...d.querySelectorAll('.agent-evidence-link')];
  expect(buttons[0].getAttribute('aria-label')).toBe('4 notes');
  buttons[0].click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  // Passage by passage (a note without a place among them), then those on the work.
  const groups = [...panel.querySelectorAll('.agent-audit-group')];
  expect(groups.map(group => group.querySelector('.agent-audit-work-head').textContent)).toEqual(['On the work']);
  const work = groups[0].querySelectorAll('.agent-audit-note');
  // The most serious first, each with its reviewer and kind.
  expect([...work].map(note => [note.dataset.kind, note.querySelector('.agent-audit-by > span:last-child').textContent])).toEqual([
    ['wrong', 'Gemini'], ['doubtful', 'GPT']]);
  // The step in the activity's words; the log's number and name for admins only.
  w.App.agentActivity = { toolName: name => ({ read_source: 'Read source' })[name] || 'Tool' };
  const again = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  const entry = [...again.querySelectorAll('.agent-audit-group')][0].querySelectorAll('.agent-audit-note')[1]
    .querySelector('.agent-audit-entry');
  expect([...entry.children].map(el => [el.textContent, el.classList.contains('admin-only')])).toEqual([
    ['Read source', false], ['#9', true], ['read_source', true]]);
  // Without the activity's words, the log's kind names it.
  expect(work[1].querySelector('.agent-audit-entry').firstChild.textContent).toBe('Tool');
  expect(work[1].textContent).toContain('The lookup names no source.');
  // Its final round failed: its notes from the run stand, its reason once.
  expect(panel.textContent).toContain('No final review from Gemini: its review could not be read.');
  expect(work[0].querySelector('.agent-audit-entry').firstChild.textContent).toBe('Agent step');
  expect(panel.querySelector('.agent-audit-live')).toBeNull();
  expect(work[0].textContent).toContain('The step skipped the file.');
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, review, 'Exact answer.');
  expect(details.querySelector('.agent-activity-check').textContent).toBe('4 notes');
  dom.window.close();
});
it('ends the review in the disclosure when it was stopped or never started, and keeps the answer complete', () => {
  const {window: w, document: d, dom} = setup();
  for (const [status, text] of [['cancelled', 'Review stopped'], ['missing', 'Not reviewed']]) {
    const details = d.createElement('div');
    w.App.agentReview.renderActivity(details, auditReview(status), 'Exact answer.');
    expect(details.textContent).toContain(text);
    expect(details.textContent).not.toContain('Waiting for the reviews.');
    expect(details.textContent).not.toContain('Reviewing the answer…');
    // The reviewers start only once the answer is written: it is complete.
    expect(w.App.agentReview.failureNote({ error: 'stopped' }, auditReview(status), 'Exact answer.')).toBe('');
  }
  expect(w.App.agentReview.failureNote({ error: 'stopped' }, auditReview('running'), 'Exact answer.')).not.toBe('');
  dom.window.close();
});
it("keeps a finished reviewer's marks on the text when the review then stops", () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  w.App.agentReview.render(body, earlyReview(), { question: 'Q', key: 't1' });
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  const stopped = { ...earlyReview(), status: 'cancelled' };
  w.App.agentReview.render(body, stopped, { question: 'Q', key: 't1' });
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(2);
  expect(w.renderStoredAuditMarks.mock.calls[1][1]).toBe(stopped.audit);
  expect(d.querySelector('.agent-review-status').textContent).toBe('Review stopped');
  dom.window.close();
});
// A review stopped
// before its final round keeps what the reviewers found while the agent
// worked (`live`); the row offers Notes and the disclosure "Read the notes".
it('offers the notes of a stopped review that kept findings from the run', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Partial text';
  const stopped = { mode: 'audit', status: 'cancelled', comparisons: [], versions: [],
    audit: { reviewers: [
      { provider: 'openai', provider_label: 'OpenAI', model: { label: 'GPT' }, status: 'cancelled' },
      { provider: 'xiaomi', provider_label: 'Xiaomi', model: { label: 'MiMo' }, status: 'failed', failure: { code: 'review_empty' } }],
      claims: [], unplaced: [],
      process: [{ model: 'OpenAI', kind: 'doubtful', note: 'The command deleted more than asked.', entry: 5,
        entry_kind: 'step', entry_name: 'openai/gpt', mark: 1, live: true }] } };
  w.App.agentReview.render(body, stopped);
  const row = d.querySelector('.agent-review');
  expect(row.hidden).toBe(false);
  expect(d.querySelector('.agent-review-status').textContent).toBe('Review stopped');
  const buttons = [...d.querySelectorAll('.agent-evidence-link')];
  expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual(['1 note']);
  // Never marks on a text that was not reviewed.
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  buttons[0].click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  // Stopped: said once, above; a reviewer's own reason only where it differs.
  expect(panel.querySelector('.agent-evidence-status').textContent).toBe('Stopped. These notes came while the agent was working.');
  expect(panel.textContent).not.toContain('the review was stopped');
  expect(panel.textContent).toContain('The command deleted more than asked.');
  // A reply without its review has its own words.
  expect(panel.textContent).toContain('No review from MiMo: its reply was empty.');
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, stopped, 'Partial text');
  expect(details.textContent).toContain('Review stopped');
  const read = details.querySelector('.agent-activity-insight-actions button');
  expect(read.textContent).toBe('Read the notes');
  expect(read.querySelector('.agent-evidence-icon')).not.toBeNull();
  expect(read.disabled).toBe(false);
  read.click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[1].section).toBe('differences');
  // Stopped without anything found: nothing to read, and no row under an unreviewed text.
  const empty = { ...stopped, audit: { ...stopped.audit, process: [] } };
  const other = d.createElement('div');
  w.App.agentReview.renderActivity(other, empty, 'Partial text');
  expect(other.querySelector('.agent-activity-insight-actions')).toBeNull();
  w.App.agentReview.render(body, empty);
  expect(d.querySelector('.agent-review:not([hidden])')).toBeNull();
  dom.window.close();
});
// A run stopped before it wrote a word keeps its reviewers'
// live marks, in the shape the server saves (AnswerAudit._stopped_early):
// no version, no answer, rows "stopped", the marks on the work only.
it('offers the notes of a run stopped before it wrote any answer', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = '';
  const stopped = { version: 1, mode: 'audit', status: 'cancelled', answer_hash: 'e3b0c442', answer_version: 0,
    comparisons: [], versions: [], checks: [],
    audit: { reviewers: [
      { provider: 'openai', provider_label: 'OpenAI', model: { label: 'GPT' }, status: 'stopped', rounds: 2, fresh: 0, pauses: 0 },
      { provider: 'anthropic', provider_label: 'Anthropic', model: { label: 'Claude' }, status: 'stopped', rounds: 2, fresh: 0, pauses: 0 }],
      claims: [], unplaced: [],
      process: [{ model: 'OpenAI', kind: 'doubtful', note: 'The lookup names no source.', entry: 7,
        entry_kind: 'step', entry_name: 'openai/gpt', mark: 1, live: true }] } };
  // The stop notice and Retry first, the notes after them.
  const notice = d.createElement('p'); notice.className = 'agent-answer-error'; notice.textContent = 'Stopped.';
  body.after(notice);
  w.App.agentReview.render(body, stopped, { key: 't1', question: 'Q' });
  expect(body.textContent).toBe('');
  const row = d.querySelector('.agent-review');
  expect(row.hidden).toBe(false);
  expect(row.previousElementSibling).toBe(notice);
  // The notice says it: no status line of the row's own.
  expect(row.querySelector('.agent-review-status').hidden).toBe(true);
  const buttons = [...d.querySelectorAll('.agent-evidence-link')];
  expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual(['1 note']);
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  buttons[0].click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.querySelector('.agent-evidence-status').textContent).toBe('Stopped. These notes came while the agent was working.');
  expect(panel.textContent).toContain('The lookup names no source.');
  expect(panel.textContent).not.toContain('the review was stopped');
  // Without an answer the turn's own stop notice stands, not "may be incomplete";
  // a stop of the user's says once what the reviewers found by then.
  expect(w.App.agentReview.failureNote({ error: 'Response stopped.' }, stopped, '')).toBe('Response stopped.');
  expect(w.App.agentReview.failureNote({ code: 'cancelled', error: 'Response stopped.' }, stopped, ''))
    .toBe('Stopped. The reviewers had 1 note by then.');
  // Without any the head over it has said it already ("Stopped after 3s").
  expect(w.App.agentReview.failureNote({ code: 'cancelled', error: 'Response stopped.' }, null, '')).toBe('');
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, stopped, '');
  expect(details.textContent).toContain('Review stopped');
  expect(details.querySelector('.agent-activity-insight-actions button').disabled).toBe(false);
  dom.window.close();
});
// Every answer stopped before it was fixed has the hash
// of "" (agent_comparison.snapshot); two such turns in one chat opened each
// other's notes, and the reader on one turn's notes swapped to the other's.
it('keeps the notes of two turns stopped before their answers apart', () => {
  const {window: w, document: d, dom} = setup({ body: '<section><div id="a1"></div></section><section><div id="a2"></div></section>' });
  const stopped = note => ({ version: 1, mode: 'audit', status: 'cancelled', answer_hash: 'e3b0c442', answer_version: 0,
    comparisons: [], versions: [], checks: [],
    audit: { reviewers: [{ provider: 'openai', provider_label: 'OpenAI', model: { label: 'GPT' }, status: 'stopped' }],
      claims: [], unplaced: [],
      process: [{ model: 'OpenAI', kind: 'doubtful', note, entry: 3, entry_kind: 'step', mark: 1, live: true }] } });
  const first = stopped('Note of the first turn.'), second = stopped('Note of the second turn.');
  const [one, two] = [d.getElementById('a1'), d.getElementById('a2')];
  one.dataset.markdown = two.dataset.markdown = '';
  const [activityOne, activityTwo] = [d.createElement('div'), d.createElement('div')];
  // As thread-history.js builds them: activity, then the row, turn by turn.
  w.App.agentReview.renderActivity(activityOne, first, '');
  w.App.agentReview.render(one, first, { key: 't1', question: 'Q1' });
  w.App.agentReview.renderActivity(activityTwo, second, '');
  w.App.agentReview.render(two, second, { key: 't2', question: 'Q2' });
  const opened = () => w.App.answerReader.openContext.mock.calls.at(-1)[0];
  activityOne.querySelector('.agent-activity-insight-actions button').click();
  const fromActivity = opened();
  expect(fromActivity.renderPanel('differences').textContent).toContain('Note of the first turn.');
  one.parentElement.querySelector('.agent-evidence-link').click();
  expect(opened()).toBe(fromActivity);
  // The second turn refreshes its own context, never the first one's.
  const refreshed = w.App.answerReader.refreshContext.mock.calls.map(([context]) => context)
    .filter(context => context.renderPanel('differences').textContent.includes('Note of the second turn.'));
  expect(refreshed.length).toBeGreaterThan(0);
  expect(refreshed.every(context => context.key !== fromActivity.key)).toBe(true);
  dom.window.close();
});
// A review without a single note says so once, in the head; a reviewer that
// gave no review offers its reason under Notes, without a number.
it('says "no objections" only in the head, and never for a reviewer that gave no review', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  const clean = auditReview('succeeded');
  clean.audit.claims = []; clean.audit.unplaced = [];
  w.App.agentReview.render(body, clean);
  expect(d.querySelector('.agent-evidence-link')).toBeNull();
  expect(w.App.agentReview.headNote(clean, true).parts[1]).toBe('no objections');
  const history = d.createElement('div');
  w.App.agentReview.renderActivity(history, clean, 'Exact answer.', { ended: true });
  expect(history.textContent).not.toMatch(/no objections/i);
  expect(d.querySelector('.agent-review-status').textContent).toBe('Review finished: no objections');
  // One of them dropped out: who checked says so in the head, and why stands under Notes.
  const part = auditReview('partial');
  part.audit.claims = []; part.audit.unplaced = [];
  w.App.agentReview.render(body, part);
  expect(d.querySelector('.agent-evidence-link').textContent).toBe('Notes');
  expect(d.querySelector('.agent-review-status').textContent).not.toMatch(/no objections/i);
  expect(w.App.agentReview.headNote(part, true).forms.partial).toBe(true);
  const failed = auditReview('failed');
  failed.audit.reviewers = failed.audit.reviewers.map(r => ({ ...r, status: 'failed', failure: { code: 'no_time' } }));
  failed.audit.claims = []; failed.audit.unplaced = [];
  w.App.agentReview.render(body, failed);
  const notes = d.querySelector('.agent-evidence-link');
  expect([notes.textContent, notes.getAttribute('aria-label')]).toEqual(['Notes', 'Notes']);
  expect(d.querySelector('.agent-review-status').textContent).toBe('Not reviewed because the reviewers did not finish');
  notes.click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  // One reason for all three, in one line.
  expect([...panel.querySelectorAll('.agent-audit-reviewers p')].map(p => p.textContent))
    .toEqual(['No review from GPT, Claude, Gemini: it ran out of time.']);
  dom.window.close();
});
// The row of an answer with sources only is the same part as a
// review's row (its phone grid needs .agent-evidence-grid).
it('builds the sources-only row like every other row under an answer', () => {
  const {window: w, document: d, dom} = setup();
  const body = d.getElementById('answer'); body.dataset.markdown = 'Plain answer.';
  w.App.agentReview.render(body, null, { sources: [{ url: 'https://example.org', title: 'Source' }], key: 't1', question: 'Q' });
  const nav = d.querySelector('.agent-review > nav');
  expect([...nav.classList]).toEqual(['consensus-footer-tabs', 'agent-evidence-links', 'agent-evidence-grid']);
  expect(d.querySelector('.agent-review').getAttribute('aria-label')).toBe('Answer evidence');
  dom.window.close();
});
// An audited turn in the history keeps its reviewers beside
// "Thought for …", as the live turn shows them; each opens the notes.
it('puts the reviewers of an audited turn in the history beside its "Thought for" line', () => {
  const {window: w, document: d, dom} = setup();
  const answer = d.querySelector('section');
  const activity = d.createElement('div');
  activity.innerHTML = '<details class="agent-activity"><summary>Thought for 1m</summary></details>';
  answer.prepend(activity);
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  body.classList.add('thread-history-answer-body');
  w.App.agentReview.render(body, auditReview('succeeded'));
  const models = activity.querySelectorAll('summary > .agent-history-models .agent-inline-model');
  expect([...models].map(button => button.getAttribute('aria-label'))).toEqual(['Notes from GPT', 'Notes from Claude', 'Notes from Gemini']);
  models[1].click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[1].section).toBe('differences');
  // Another render keeps one row of them.
  w.App.agentReview.render(body, { ...auditReview('succeeded'), answer_hash: 'audit-hash' });
  expect(activity.querySelectorAll('.agent-history-models')).toHaveLength(1);
  dom.window.close();
});
// A turn in the history whose review still ran (the
// chat opened again within its seconds) had clickable reviewers, whose notes
// said "no complete answer arrived". They wait as its Notes do.
it('keeps the reviewers of a history turn shut while its review runs', () => {
  const {window: w, document: d, dom} = setup();
  const answer = d.querySelector('section');
  const activity = d.createElement('div');
  activity.innerHTML = '<details class="agent-activity"><summary>Thought for 1m</summary></details>';
  answer.prepend(activity);
  const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
  body.classList.add('thread-history-answer-body');
  const running = waitingReview();
  w.App.agentReview.render(body, running);
  let models = activity.querySelectorAll('summary > .agent-history-models .agent-inline-model');
  expect(models).toHaveLength(3);
  expect([...models].every(button => button.disabled)).toBe(true);
  const opened = w.App.answerReader.openContext.mock.calls.length;
  models[0].click();
  expect(w.App.answerReader.openContext.mock.calls.length).toBe(opened);
  // Done: they open the notes.
  w.App.agentReview.render(body, auditReview('succeeded'));
  models = activity.querySelectorAll('summary > .agent-history-models .agent-inline-model');
  expect([...models].some(button => button.disabled)).toBe(false);
  models[0].click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[1].section).toBe('differences');
  dom.window.close();
});
// Also at the hand-over, before the server's "off": the review of the fixed
// answer is still "required" then (agent_comparison.capture), and no
// reviewer starts any more.
it.each(['off', 'required'])('says an answer nobody reviewed by the account\'s setting is not reviewed, never "Reviewing…" (%s)', status => {
  for (const [setting, words] of [['off', 'Not reviewed · reviewers off'], ['workspace', 'Not reviewed · no work in the workspace']]) {
    const {window: w, document: d, dom} = setup();
    const body = d.getElementById('answer'); body.dataset.markdown = 'Exact answer.';
    const review = { ...auditReview(status), audit: { reviewers: [], setting } };
    w.App.agentReview.render(body, review, { sources: [{ url: 'https://example.org', title: 'Source' }], question: 'Q', key: 't1' });
    const row = d.querySelector('.agent-review > .agent-review-status');
    expect(row.textContent).toBe(words);
    expect(row.dataset.state).toBe('off');
    const details = d.createElement('div');
    w.App.agentReview.renderActivity(details, review, 'Exact answer.');
    expect(details.hidden).toBe(false);
    expect(details.textContent).toContain(setting === 'off' ? 'reviewers were off' : 'only work in the workspace');
    expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
    // No Notes to read or to wait for, the sources stay.
    expect([...d.querySelectorAll('.agent-evidence-link')].map(b => b.getAttribute('aria-label'))).toEqual(['1 source']);
    expect(d.querySelector('.agent-review-reviewers').hidden).toBe(true);
    expect(w.App.agentReview.unreviewedBySetting(review)).toBe(true);
    dom.window.close();
  }
});

it('waits for reviewers that follow the work or are set to review every answer', () => {
  const {window: w} = setup();
  const nobody = w.App.agentReview.unreviewedBySetting;
  const review = audit => ({ ...auditReview('required'), audit });
  expect(nobody(review({ reviewers: [] }))).toBe(false);
  expect(nobody(review({ reviewers: [{ provider: 'openai', status: 'running' }], setting: 'workspace' }))).toBe(false);
  // Before the answer is fixed, the workspace may still bring them.
  expect(nobody({ ...review({ reviewers: [], setting: 'workspace' }), versions: [] })).toBe(false);
});

// An answer written at a limit of its message (agent_delegation.py
// WRAP_UP_REASONS): the app's own sentence for the limit, and whether a
// follow-up can go on with the work.
it('names the limit a response ended at and whether a follow-up can go on', () => {
  const { window: w } = setup();
  const note = w.App.agentReview.wrapUpNote;
  const turn = (reason, more = {}) => ({ status: 'completed', agent_wrap_up: { reason, steps: 3, seconds: 12 }, ...more });
  expect(note(turn('steps'))).toEqual({ text: 'This response reached its step limit.', reason: 'steps', resume: true });
  expect(['time', 'context', 'repeat', 'tools'].map(reason => note(turn(reason)).resume)).toEqual([true, true, true, true]);
  expect(note(turn('tools')).text).toBe('This response ended because the tools it needed kept failing.');
  expect(['allowance', 'invalid'].map(reason => note(turn(reason)).resume)).toEqual([false, false]);
  // Its answer stands while the reviewers still work on it.
  expect(note(turn('time', { status: 'pending', agent_answer_fixed: true })).reason).toBe('time');
  // No limit, an unknown one, a failure or a turn without its answer: nothing.
  expect(note({ status: 'completed' })).toBeNull();
  expect(note(turn('other'))).toBeNull();
  expect(note(turn('steps', { agent_failure: { code: 'run_limit', error: 'x' } }))).toBeNull();
  expect(note(turn('steps', { status: 'pending' }))).toBeNull();
  expect(note(null)).toBeNull();
});

// --- Findings for the agent (Settings › Agent › Pass notes to the agent) ---
// The review as agent_review_feedback leaves it at each stage: while the
// reviewers review ("live"), while the agent checks their findings
// ("checking"), and once its pass is through ("done": s1 corrected, its claim
// gone and the answer's second version; s2 disputed, its mark kept).
const ORIGINAL = 'Tickets cost 18 euros. The arena opened in 80 AD.';
const CORRECTED = 'Tickets cost 24 euros since 2025. The arena opened in 80 AD.';
function feedbackReview(stage) {
  const review = auditReview('succeeded');
  review.versions = [{ id: 1, text: ORIGINAL, hash: 'h1', status: 'succeeded', comparison_ids: [] }];
  review.answer_hash = 'h1';
  delete review.audit.issues;
  const wrong = { model: 'OpenAI', kind: 'wrong', note: 'The ticket costs 24 euros since 2025.',
    source: 'https://example.org/tickets', target: '18 euros', mark: 1, finding: 's1' };
  const doubt = { model: 'Anthropic', kind: 'doubtful', note: 'Some sources say 72 AD.', mark: 2, finding: 's2' };
  review.audit.claims = [
    { anchor: 'Tickets cost 18 euros.', kind: 'wrong', audit: true, agree: [], dissent: [wrong] },
    { anchor: 'The arena opened in 80 AD.', kind: 'doubtful', audit: true, agree: [], dissent: [doubt] }];
  review.audit.unplaced = [];
  const findings = [{ id: 's1', on: 'answer', kind: 'wrong', voices: 1, hard: true, state: 'open' },
    { id: 's2', on: 'answer', kind: 'doubtful', voices: 2, hard: true, state: 'open' }];
  review.audit.feedback = { status: 'live', findings, counts: { delivered: 0, corrected: 0, disputed: 0, cut: 0 } };
  if (stage === 'checking') {
    review.audit.feedback.status = 'checking';
    for (const finding of findings) Object.assign(finding, { state: 'checking', delivered: 'final' });
  } else if (stage === 'done') {
    review.audit.feedback.status = 'done';
    Object.assign(findings[0], { state: 'corrected', delivered: 'final', before: 'Tickets cost 18 euros.',
      after: 'Tickets cost 24 euros since 2025.', notes: [{ model: 'OpenAI', kind: 'wrong', note: wrong.note, source: wrong.source }] });
    Object.assign(findings[1], { state: 'disputed', delivered: 'final', reason: 'The opening games were held in 80 AD.' });
    review.versions.push({ id: 2, text: CORRECTED, hash: 'h2', status: 'succeeded', comparison_ids: [], corrects: 1 });
    review.answer_version = 2; review.answer_hash = 'h2';
    review.audit.claims = [review.audit.claims[1]];
  } else if (stage === 'skipped') {
    // The pass got both findings and ran out of time: they are open again.
    Object.assign(review.audit.feedback, { status: 'done', skipped: 'no_time' });
    for (const finding of findings) finding.delivered = 'final';
  }
  return review;
}
function feedbackSetup({ automatic = true, painted = true } = {}) {
  const app = setup();
  app.window.App.userSettings = { get: key => key === 'auto_apply_corrections' ? automatic : undefined };
  app.window.requestAnimationFrame = cb => { if (painted) cb(); };
  app.window.App.streamReveal = { rewrite: vi.fn((body, change) => change()) };
  app.window.renderAuditChecking = vi.fn(() => 1);
  // What the agent made of a finding, as consensus-insights.js says it on a mark.
  app.window.auditFindingVerdict = (items, audit) => {
    const finding = (audit.feedback?.findings || []).find(found => items.some(item => item?.finding === found.id));
    return finding?.state === 'disputed' ? { reply: finding.reason }
      : finding?.state === 'open' ? { unchecked: 'Not checked by the agent: the correction did not finish.' } : null;
  };
  const body = app.document.getElementById('answer');
  app.window.injectMarkdown(body, ORIGINAL);
  body.dataset.markdown = ORIGINAL;
  return { ...app, body };
}
const notesCell = d => d.querySelector('.agent-evidence-link[data-section="differences"]');

it('without the setting a review renders as before, also while its run goes on', () => {
  const today = setup(), live = setup();
  for (const { document: d } of [today, live]) d.getElementById('answer').dataset.markdown = 'Exact answer.';
  today.window.App.agentReview.render(today.document.getElementById('answer'), auditReview('succeeded'), { key: 't1' });
  live.window.App.agentReview.render(live.document.getElementById('answer'), auditReview('succeeded'), { key: 't1', ended: false });
  expect(live.window.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  expect(live.document.body.innerHTML).toBe(today.document.body.innerHTML);
  const details = [today, live].map(({ document: d, window: w }, index) => {
    const host = d.createElement('div');
    w.App.agentReview.renderActivity(host, auditReview('succeeded'), 'Exact answer.', index ? { ended: false } : undefined);
    return host.innerHTML;
  });
  expect(details[1]).toBe(details[0]);
});

it('draws the first sweep before its pause clock loads and hands it over in place', async () => {
  const { window: w, body } = feedbackSetup();
  const watch = vi.fn();
  let ready;
  const loading = new Promise(resolve => { ready = resolve; });
  w.App.later = { ready: () => false, load: vi.fn(() => loading) };
  w.App.textBands = { now: () => null, watch: vi.fn() };
  w.renderAuditChecking = () => {
    body.innerHTML = '<span class="cx-claim is-agent-checking">First</span>';
  };
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  const first = body.querySelector('.is-agent-checking');
  expect(first).not.toBeNull();
  expect(w.App.later.load).toHaveBeenCalledWith('text-bands', { quiet: true });
  const phase = body.style.getPropertyValue('--checking-phase');
  w.App.textBands = { watch };
  ready(true);
  await loading;
  expect(watch).toHaveBeenCalledWith(body);
  expect(body.querySelector('.is-agent-checking')).toBe(first);
  expect(body.style.getPropertyValue('--checking-phase')).toBe(phase);
});

it('starts the bands of checked sentences by the clock that rests with them, and hands them over', () => {
  const { window: w, body } = feedbackSetup();
  const seen = [];
  w.renderAuditChecking = vi.fn(() => seen.push(body.style.getPropertyValue('--checking-phase')));
  w.App.textBands = { now: () => 1800 * 4 + 250, watch: vi.fn(() => seen.push('watched')) };
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  expect(seen).toEqual(['-250ms', 'watched']);
  expect(w.App.textBands.watch).toHaveBeenCalledWith(body);
});

it('shows no mark while the reviewers review and the agent checks their findings, then the review at once', () => {
  const { window: w, document: d, body } = feedbackSetup();
  // The reviewers still read: nothing at the sentences.
  const reading = feedbackReview('live');
  reading.audit.claims = [];
  w.App.agentReview.render(body, reading, { key: 't1', ended: false });
  const status = d.querySelector('.agent-review-status');
  expect([status.textContent, status.classList.contains('visually-hidden')]).toEqual(['Reviewing the answer…', false]);
  expect(d.querySelector('.agent-review-findings')).toBeNull();
  expect(w.renderAuditChecking).not.toHaveBeenCalled();
  // The first reviewer is through with notes: their sentences step into the
  // grey at once, without a mark and without a line; the row goes on reviewing.
  w.App.agentReview.render(body, feedbackReview('live'), { key: 't1', ended: false });
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  expect([w.renderAuditChecking.mock.calls[0][2].still, [...w.renderAuditChecking.mock.calls[0][2].standing]]).toEqual([false, []]);
  expect([status.textContent, status.classList.contains('visually-hidden')]).toEqual(['Reviewing the answer…', false]);
  expect(d.querySelector('.agent-review-findings')).toBeNull();
  expect(d.querySelector('.agent-review-reviewers').hidden).toBe(false);
  expect(body.style.getPropertyValue('--checking-phase')).toMatch(/^-\d+ms$/);
  // The agent checks: still no mark, the notes still wait.
  w.renderAuditChecking.mockClear();
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  expect([w.renderAuditChecking.mock.calls[0][2].still, [...w.renderAuditChecking.mock.calls[0][2].standing]]).toEqual([false, []]);
  // No second paragraph under the answer: the live line over it says that
  // it is being refined (agent-activity.js); the live region says how many
  // notes. The reviewers' marks have done their part.
  expect([status.textContent, status.classList.contains('visually-hidden')]).toEqual(['The agent is refining the answer with 2 notes…', true]);
  expect(d.querySelector('.agent-review-reviewers').hidden).toBe(true);
  expect([notesCell(d).disabled, notesCell(d).textContent]).toEqual([true, 'Notes']);
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, feedbackReview('checking'), ORIGINAL, { ended: false });
  expect(details.querySelector('h4').textContent).toBe('The agent is refining the answer with 2 notes…');
  expect(details.querySelector('.agent-activity-check')).toBeNull();
  expect(w.App.streamReveal.rewrite).not.toHaveBeenCalled();
  expect(body.textContent).toBe(ORIGINAL);
  w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: false });
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  expect(w.renderAuditChecking).toHaveBeenCalledTimes(1);
  expect(notesCell(d).disabled).toBe(false);
});

it('keeps a sentence standing in the grey through the renders that follow', () => {
  const { window: w, body } = feedbackSetup();
  // As consensus-insights.js marks a noted sentence.
  w.renderAuditChecking = vi.fn(host => {
    const span = host.ownerDocument.createElement('span');
    span.className = 'cx-claim is-agent-checking';
    span.dataset.claim = '0:Tickets cost 18 euros.';
    host.append(span);
    return 1;
  });
  w.App.agentReview.render(body, feedbackReview('live'), { key: 't1', ended: false });
  expect([...w.renderAuditChecking.mock.calls[0][2].standing]).toEqual([]);
  // The pass begins: the same sentence, built anew, is told that it stood there.
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  expect(w.renderAuditChecking).toHaveBeenCalledTimes(2);
  expect([...w.renderAuditChecking.mock.calls[1][2].standing]).toEqual(['0:Tickets cost 18 euros.']);
  expect(body.querySelector('.is-leaving')).toBeNull();
});

it('sweeps without motion where motion is off, and never sweeps a run that ended', () => {
  const still = feedbackSetup();
  still.window.App.userSettings = { get: name => (name === 'stream_animation' ? false : undefined) };
  still.window.App.agentReview.render(still.body, feedbackReview('checking'), { key: 't1', ended: false });
  expect(still.window.renderAuditChecking.mock.calls[0][2]).toMatchObject({ still: true });
  const reduced = feedbackSetup();
  reduced.window.matchMedia = query => ({ matches: query.includes('reduce') });
  reduced.window.App.agentReview.render(reduced.body, feedbackReview('checking'), { key: 't1', ended: false });
  expect(reduced.window.renderAuditChecking.mock.calls[0][2]).toMatchObject({ still: true });
  // A stored turn, or one whose run is over: its review as it stands, no sweep.
  for (const evidence of [{ key: 't1', ended: true }, { key: 't1' }]) {
    const { window: w, document: d, body } = feedbackSetup();
    w.App.agentReview.render(body, feedbackReview('checking'), evidence);
    expect(w.renderAuditChecking).not.toHaveBeenCalled();
    expect(d.querySelector('.agent-review-findings')).toBeNull();
  }
});

it('ends a sweep it sees no end of after the pass\'s own deadline, also through renders of the same state', () => {
  vi.useFakeTimers();
  const { window: w, body } = feedbackSetup();
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  vi.advanceTimersByTime(100000);
  // Another frame of the run with the same state keeps the deadline.
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  vi.advanceTimersByTime(79000);
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  vi.advanceTimersByTime(2000);
  // No end came: the review shows its marks, the sweep is gone.
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  expect(w.renderAuditChecking).toHaveBeenCalledTimes(1);
  // Later frames of the same state (the base view, a pending turn in the
  // history) still see no end: the sweep stays over, no new deadline runs.
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  vi.advanceTimersByTime(200000);
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  expect(w.renderAuditChecking).toHaveBeenCalledTimes(1);
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  // A pass over other notes is a sweep of its own.
  const other = feedbackReview('checking');
  other.audit.feedback.findings[0].id = 's3';
  w.App.agentReview.render(body, other, { key: 't1', ended: false });
  expect(w.renderAuditChecking).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

it('ends a sweep with the newest review of it, marks that came in meanwhile included', () => {
  vi.useFakeTimers();
  const { window: w, body } = feedbackSetup();
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  vi.advanceTimersByTime(60000);
  // A late reviewer marks a third sentence: the same sweep (same findings checked).
  const later = feedbackReview('checking');
  later.audit.claims.push({ anchor: 'It seats 50,000.', kind: 'doubtful', audit: true, agree: [],
    dissent: [{ model: 'Google', kind: 'doubtful', note: 'Estimates vary.', mark: 3 }] });
  w.App.agentReview.render(body, later, { key: 't1', ended: false });
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  vi.advanceTimersByTime(121000);
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  expect(w.renderStoredAuditMarks.mock.calls[0][1].claims).toHaveLength(3);
  vi.useRealTimers();
});

it('ends a pass it sees no end of also when no sentence on screen carries a note', () => {
  vi.useFakeTimers();
  const { window: w, document: d, body } = feedbackSetup();
  const quiet = () => {
    const review = feedbackReview('checking');
    review.audit.process = review.audit.claims.map((claim, index) => ({ ...claim.dissent[0], entry: index + 1 }));
    review.audit.claims = [];
    return review;
  };
  w.App.agentReview.render(body, quiet(), { key: 't1', ended: false });
  const status = d.querySelector('.agent-review-status');
  expect([status.textContent, notesCell(d).disabled]).toEqual(['The agent is refining the answer with 2 notes…', true]);
  vi.advanceTimersByTime(181000);
  expect(status.textContent).not.toContain('refining');
  expect(notesCell(d).disabled).toBe(false);
  // The base view renders the same state again: the pass stays over.
  w.App.agentReview.render(body, quiet(), { key: 't1', ended: false });
  expect([status.textContent.includes('refining'), notesCell(d).disabled]).toEqual([false, false]);
  vi.useRealTimers();
});

it('takes the refined answer at once where a stored draft was only just opened', () => {
  const { window: w, body } = feedbackSetup({ automatic: false });
  const review = w.App.agentReview, done = feedbackReview('done');
  review.shownText(body, ORIGINAL, 'turn');
  review.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  expect(review.shownText(body, CORRECTED, 'turn', done)).toBe(ORIGINAL);
  review.unread(body);
  expect(review.shownText(body, CORRECTED, 'turn', done)).toBe(CORRECTED);
});

it('holds a painted draft across final snapshots, applies on demand and scopes undo to the turn', () => {
  const { window: w, document: d, body } = feedbackSetup({ automatic: false });
  const review = w.App.agentReview, done = feedbackReview('done');
  review.shownText(body, ORIGINAL, 'turn');
  review.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  expect(review.shownText(body, CORRECTED, 'turn', done)).toBe(ORIGINAL);
  review.render(body, done, { key: 't1', ended: true });
  // The other note is still open: the line of the corrections says so, before and after.
  const open = () => [d.querySelector('.agent-corrections-open').textContent, d.querySelector('.agent-corrections').classList.contains('has-open')];
  expect(open()).toEqual(['1 note open', true]);
  const button = d.querySelector('.agent-corrections-apply');
  expect(body.textContent).toBe(ORIGINAL);
  expect(w.App.streamReveal.rewrite).not.toHaveBeenCalled();
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  expect(review.shownText(body, CORRECTED, 'turn', done)).toBe(ORIGINAL);
  button.click();
  expect(body.textContent).toBe(CORRECTED);
  expect(review.shownText(body, ORIGINAL, 'turn', done)).toBe(CORRECTED);
  expect(w.App.streamReveal.rewrite).toHaveBeenCalledTimes(1);
  review.render(body, done, { key: 't1', ended: true });
  expect(d.querySelectorAll('.agent-corrections')).toHaveLength(1);
  expect(d.querySelector('.agent-corrections > [role="status"]').textContent).toBe('Corrected');
  expect(open()).toEqual(['1 note open', true]);
  d.querySelector('.agent-corrections-undo').click();
  expect(body.textContent).toBe(ORIGINAL);
  expect(review.shownText(body, CORRECTED, 'other', done)).toBe(CORRECTED);
  expect(d.querySelector('.agent-corrections')).toBeNull();
  button.click();
  expect(w.App.streamReveal.rewrite).toHaveBeenCalledTimes(2);
});

it('uses the specific reviewer quote from the draft even after that claim leaves the audit', () => {
  const { window: w, body } = feedbackSetup({ automatic: false });
  w.markCorrection = vi.fn(() => []);
  w.App.agentReview.render(body, feedbackReview('live'), { key: 't1', ended: false });
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: true });
  const [, anchor, ranges] = w.markCorrection.mock.lastCall;
  expect(ranges.map(({ start, end }) => anchor.slice(start, end))).toEqual(['18 euros']);
});

it('tracks the updated amounts in their new positions and skips unchanged text beside deletions', () => {
  const { window: w, body } = feedbackSetup({ automatic: false });
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: true });
  w.document.querySelector('.agent-corrections-apply').click();
  const ranges = w.App.streamReveal.rewrite.mock.lastCall[2];
  const changed = (a, b) => ranges(a, b).map(({ start, end }) => b.slice(start, end));
  expect(changed('Im März 20 %, im April 20 %, im Mai 30 %.', 'Im März 20 %, im April 25 %, im Mai 35 %.'))
    .toEqual(['25 %', '35 %']);
  expect(changed('3,20 € für zwei Tage.', '3,60 € für zwei volle Tage.')).toEqual(['3,60 €', 'volle']);
  expect(changed('Es dauert 20 Minuten oder länger.', 'Es dauert 20 Minuten.')).toEqual([]);
});

it('does not present a stylistic rewrite beside a precise quote as another mistake', () => {
  const { window: w, body } = feedbackSetup({ automatic: false });
  const done = feedbackReview('done');
  done.audit.feedback.findings[0].after = 'Admission costs 24 euros.';
  done.versions[1].text = ORIGINAL.replace('Tickets cost 18 euros.', 'Admission costs 24 euros.');
  w.markCorrection = vi.fn(() => []);
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  w.App.agentReview.render(body, done, { key: 't1', ended: true });
  const [, anchor, ranges] = w.markCorrection.mock.lastCall;
  expect(ranges.map(({ start, end }) => anchor.slice(start, end))).toEqual(['18 euros']);
});

it.each([
  ['Der Zug ist pünktlich.', 'Der Zug ist nicht pünktlich.', []],
  ['Berlin hat Einwohner.', 'Berlin hat 3,8 Millionen Einwohner.', []],
  ['München ist groß.', 'München ist groß. Es gibt dort viele Parks.', []],
  ['Die Orte sind Köln und Berlin.', 'Die Orte sind Bonn und Essen.', ['Köln', 'Berlin']],
  ['Der Weg ist 5 km lang.', 'Der Weg ist 6 km lang.', ['5 km']],
  ['Der Ausfall kostet weitere 1–2 Punkte.',
    'Der Ausfall kostet schätzungsweise weitere 1–2 Punkte; es gibt keine genaue Angabe.', ['1–2 Punkte']],
  ['Die Differenz liegt bei 1,5 – 2,5 Prozentpunkten.', 'Die Differenz liegt bei 1,5 – 2,5 Prozentpunkten (geschätzt).',
    ['1,5 – 2,5 Prozentpunkten']],
  ['The gap is 2-4 points.', 'The gap is 2-4 points (estimated).', ['2-4 points']],
  ['Der Wert liegt bei 1–2 Punkten.', 'Der Wert liegt bei 1–2 Punkten. Eine neue Aussage.', []],
  ['Zuerst 1–2 Punkte, dann weitere Messungen.', 'Zuerst 1–2 Punkte, dann weitere vorläufige Messungen.', []],
  ['Start 08:15, Ende 11:20.', 'Start 08:30, Ende 11:25.', ['08:15', '11:20']],
])('keeps only verifiable corrections in %s', (before, after, expected) => {
  const { window: w, body } = feedbackSetup({ automatic: false });
  const draft = feedbackReview('live'), done = feedbackReview('done');
  draft.versions[0].text = done.versions[0].text = body.dataset.markdown = body.textContent = before;
  draft.audit.claims = [];
  done.versions[1].text = after;
  Object.assign(done.audit.feedback.findings[0], { before, after });
  w.markCorrection = vi.fn(() => []);
  w.App.agentReview.render(body, draft, { key: 't1', ended: false });
  w.App.agentReview.render(body, done, { key: 't1', ended: true });
  const [, anchor, ranges] = w.markCorrection.mock.lastCall;
  expect(ranges.map(({ start, end }) => anchor.slice(start, end))).toEqual(expected);
  w.document.querySelector('.agent-corrections-apply').click();
  expect(body.dataset.markdown).toBe(after);
});

it('never composes a partial draft if the edits cannot reconstruct the reviewed Markdown', () => {
  const { window: w, document: d, body } = feedbackSetup({ automatic: false });
  const done = feedbackReview('done');
  done.audit.feedback.findings[0].before = 'Not the passage in this draft.';
  w.markCorrection = vi.fn();
  w.App.agentReview.render(body, feedbackReview('live'), { key: 't1', ended: false });
  w.App.agentReview.render(body, done, { key: 't1', ended: true });
  expect(w.markCorrection).not.toHaveBeenCalled();
  expect(body.textContent).toBe(ORIGINAL);
  d.querySelector('.agent-corrections-apply').click();
  expect(body.textContent).toBe(CORRECTED);
});

it('shows only the finished answer when review and draft land in one frame', () => {
  const { window: w, document: d, body } = feedbackSetup({ automatic: false, painted: false });
  w.App.agentReview.render(body, feedbackReview('live'), { key: 't1', ended: false });
  w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: true });
  expect(body.textContent).toBe(CORRECTED);
  expect(d.querySelector('.agent-corrections')).toBeNull();
  expect(w.App.streamReveal.rewrite).not.toHaveBeenCalled();
});

it('rewrites a corrected sentence in place in the light, with no mark on it and its trace under Notes', () => {
  const { window: w, document: d, body } = feedbackSetup();
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  const done = feedbackReview('done');
  w.App.agentReview.render(body, done, { key: 't1', ended: false });
  expect(w.App.streamReveal.rewrite).toHaveBeenCalledTimes(1);
  expect(w.App.streamReveal.rewrite.mock.calls[0][0]).toBe(body);
  expect([body.dataset.markdown, body.textContent]).toEqual([CORRECTED, CORRECTED]);
  // The marks go on the corrected text: only the disputed finding's claim.
  expect(w.renderStoredAuditMarks.mock.calls[0][1].claims.map(claim => claim.anchor)).toEqual(['The arena opened in 80 AD.']);
  // The answer's next frame keeps the corrected text (agent-chat.js renderAnswerBody).
  expect(w.App.agentReview.shownText(body, ORIGINAL)).toBe(CORRECTED);
  expect(w.App.agentReview.shownText(body, 'Another answer.')).toBe('Another answer.');
  // The reused answer surface shows another turn now: the correction no longer belongs to it.
  expect(body._corrected).toBe(null);
  expect(w.App.agentReview.shownText(body, ORIGINAL)).toBe(ORIGINAL);
  // Every note is counted once, the corrected sentence's too.
  expect(notesCell(d).getAttribute('aria-label')).toBe('2 notes');
  notesCell(d).click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  const fixed = panel.querySelector('.agent-audit-corrected');
  expect(fixed.closest('.agent-audit-group').querySelector('h5').textContent).toBe('Corrected by the agent');
  // One line, the changed words marked: a word diff, not two sentences.
  const line = fixed.querySelector('.agent-audit-diff');
  expect(line.textContent).toBe('Tickets cost 18 → 24 euros since 2025.');
  expect([...line.querySelectorAll('del')].map(el => el.textContent)).toEqual(['18']);
  expect([...line.querySelectorAll('ins')].map(el => el.textContent)).toEqual(['24', 'since 2025']);
  // The reviewer's reason is folded under its name.
  const fold = fixed.querySelector('details.agent-audit-fold');
  expect(fold.open).toBe(false);
  expect(fold.querySelector('summary .agent-audit-kind').textContent).toBe('Error in the draft');
  expect(fold.querySelector('.agent-audit-text').textContent).toBe('The ticket costs 24 euros since 2025.');
  // Where the agent disagreed, its reason follows the reviewers' note.
  const disputed = [...panel.querySelectorAll('.agent-audit-passage')].find(passage => passage.textContent.includes('72 AD'));
  const reply = disputed.querySelector('.agent-audit-reply');
  expect([reply.querySelector('.agent-audit-kind').textContent, reply.querySelector('.agent-audit-text').textContent])
    .toEqual(['The agent disagrees', 'The opening games were held in 80 AD.']);
  expect([...panel.querySelectorAll('.agent-audit-tally > span')].map(span => span.textContent)).toEqual(['1 doubtful']);
  // The reader opens with what came of the pass.
  expect(panel.querySelector('.agent-evidence-status').textContent).toBe('1 sentence improved · 1 note open');
  // The activity counts the same, and names the correction.
  const details = d.createElement('div');
  w.App.agentReview.renderActivity(details, done, CORRECTED, { ended: true });
  expect(details.querySelector('.agent-activity-check').textContent)
    .toBe('2 notes · 1 sentence improved');
  // No line under the row says it again: the head over the answer does.
  expect(d.querySelector('.agent-review-findings')).toBeNull();
  // The reviewers who gave their review by name (without the page's model
  // families, by their providers' labels); the one that failed is not named.
  // A narrower head picks one of the shorter forms, each whole.
  expect(w.App.agentReview.headNote(done, true)).toEqual({ live: false, by: 0, open: 1,
    parts: ['checked by OpenAI and Anthropic', '1 note open'],
    forms: { full: 'checked by OpenAI and Anthropic', count: 'checked by 2 AIs', brief: 'checked', least: 'checked',
      partial: false } });
  const part = structuredClone(done);
  part.status = 'partial';
  part.audit.reviewers[1].status = 'failed';
  expect(w.App.agentReview.headNote(part, true).forms).toEqual({ full: 'checked in part by OpenAI',
    count: 'checked in part by 1 AI', brief: 'checked in part', least: 'checked in part', partial: true });
  expect(w.App.agentReview.correctionUnchecked(done)).toBe(false);
});

it('keeps both times intact and counts a corrected error only as a correction', () => {
  const { window: w, document: d, body } = feedbackSetup();
  const result = feedbackReview('done');
  const audit = result.audit;
  audit.claims = [];
  const [first, second] = audit.feedback.findings;
  Object.assign(first, { before: 'Arrival at 23:25.', after: 'Arrival at 23:33.' });
  Object.assign(second, { state: 'corrected', before: 'We need 8 buses.', after: 'We need 15 buses.',
    notes: [{ model: 'Anthropic', kind: 'wrong', note: 'The other group needs seven buses.' }] });
  w.App.agentReview.render(body, result, { key: 't1', ended: true });
  notesCell(d).click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.querySelector('.agent-audit-tally, .agent-evidence-status')).toBeNull();
  expect(panel.querySelector('h5').textContent).toBe('2 corrections');
  expect([...panel.querySelectorAll('.agent-audit-swap')].map(el => el.textContent))
    .toEqual(['23:25 → 23:33', '8 → 15']);
  expect(panel.querySelectorAll('details[open]')).toHaveLength(2);
  expect(panel.querySelectorAll('.agent-audit-by')).toHaveLength(2);
});

it('shows another place that changed with the sentence as part of the same correction', () => {
  const { window: w, document: d, body } = feedbackSetup();
  const result = feedbackReview('done');
  result.audit.claims = [];
  Object.assign(result.audit.feedback.findings[0], { before: 'Tickets cost 18 euros.', after: 'Tickets cost 24 euros.',
    also: [{ before: 'In all: 18 euros.', after: 'In all: 24 euros.' }] });
  w.App.agentReview.render(body, result, { key: 't1', ended: true });
  notesCell(d).click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect([...panel.querySelectorAll('.agent-audit-corrected .agent-audit-swap')].map(el => el.textContent))
    .toEqual(['18 → 24', '18 → 24']);
  expect(panel.querySelectorAll('.agent-audit-corrected')).toHaveLength(1);
});

// A long corrected sentence keeps a few words around each change and elides
// the rest; one rewritten through and through shows as before and after.
it('shortens a long corrected sentence to its changes and shows a rewrite as two lines', () => {
  const { window: w, document: d, body } = feedbackSetup();
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  const done = feedbackReview('done');
  const before = 'Die Geschäftszahlen zeigen das Gegenteil eines Kollaps: OpenAI hat im Q3 erstmals über $10 Bio. '
    + 'Quartalsumsatz gemeldet, rund 50 % mehr als im Vorquartal, mit ca. $50 Bio. Umsatz-Run-Rate und mehr als '
    + '100 Mio. bezahlten Abos (TechCrunch/Bloomberg).';
  const after = before.replaceAll('Bio.', 'Mrd.') + ' Die übrigen Zahlen sind als Mrd. zu lesen.';
  Object.assign(done.audit.feedback.findings[0], { before, after });
  const rewrite = { ...done.audit.feedback.findings[0], id: 's9', before: 'The arena held 50,000.', after: 'Seats: about fifty thousand people.' };
  done.audit.feedback.findings.push(rewrite);
  w.App.agentReview.render(body, done, { key: 't1', ended: true });
  notesCell(d).click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  const [long, rewritten] = panel.querySelectorAll('.agent-audit-corrected');
  const line = long.querySelector('.agent-audit-diff');
  // Six words before the first change; the runs between changes are short enough to stay.
  expect(line.textContent).toBe('… hat im Q3 erstmals über $10 Bio → Mrd. Quartalsumsatz gemeldet, rund 50 % mehr als im '
    + 'Vorquartal, mit ca. $50 Bio → Mrd. Umsatz-Run-Rate und mehr als 100 Mio. bezahlten Abos (TechCrunch/Bloomberg). '
    + 'Die übrigen Zahlen sind als Mrd. zu lesen.');
  expect([...line.querySelectorAll('del')].map(el => el.textContent)).toEqual(['Bio', 'Bio']);
  expect([...line.querySelectorAll('ins')].map(el => el.textContent))
    .toEqual(['Mrd', 'Mrd', 'Die übrigen Zahlen sind als Mrd. zu lesen.']);
  expect(line.querySelectorAll('.agent-audit-gap')).toHaveLength(1);
  // Between two changes a long unchanged stretch keeps six words on each side.
  const middle = feedbackReview('done');
  Object.assign(middle.audit.feedback.findings[0], {
    before: 'Alpha one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen omega.',
    after: 'Beta one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen gamma.' });
  w.App.agentReview.render(body, middle, { key: 't1', ended: true });
  notesCell(d).click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences')
    .querySelector('.agent-audit-diff').textContent)
    .toBe('Alpha → Beta one two three four five six … ten eleven twelve thirteen fourteen fifteen omega → gamma.');
  // Words match, blanks never on their own: a moved phrase reads as one change.
  const moved = feedbackReview('done');
  Object.assign(moved.audit.feedback.findings[0], {
    before: 'Opus 5.5 erschien am 22.9., Fable 5.2 und Mythos 5.2 am 9.11. öffentlich (Anthropic).',
    after: 'Opus 5.5 erschien am 22.9., Fable 5.2 am 9.11. öffentlich; Mythos 5.2 ist nur für geprüfte '
      + 'Organisationen verfügbar (Anthropic Release Notes).' });
  w.App.agentReview.render(body, moved, { key: 't1', ended: true });
  notesCell(d).click();
  const movedLine = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences')
    .querySelector('.agent-audit-diff');
  expect([...movedLine.querySelectorAll('del')].map(el => el.textContent)).toEqual(['und Mythos 5.2']);
  expect([...movedLine.querySelectorAll('ins')].map(el => el.textContent))
    .toEqual(['; Mythos 5.2 ist nur für geprüfte Organisationen verfügbar', 'Release Notes']);
  expect(rewritten.querySelector('.agent-audit-diff')).toBeNull();
  expect([rewritten.querySelector('del').textContent, rewritten.querySelector('ins').textContent])
    .toEqual(['The arena held 50,000.', 'Seats: about fifty thousand people.']);
});

// The sentences being checked rest in grey (agent-chat.css): when the pass
// ends, the kept one goes back to ink before its mark comes, the corrected
// one stays grey until its new words come in; a render in between waits.
it('lets the checked sentences go back to ink before the marks and the new words come', () => {
  vi.useFakeTimers();
  const { window: w, body } = feedbackSetup();
  w.App.streamReveal.active = () => true;
  w.renderAuditChecking = vi.fn(target => {
    target.innerHTML = '<span class="cx-claim is-agent-checking" data-findings="s1">Tickets cost 18 euros.</span> '
      + '<span class="cx-claim is-agent-checking" data-findings="s2">The arena opened in 80 AD.</span>';
    return 2;
  });
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  const [fixed, kept] = body.querySelectorAll('.is-agent-checking');
  w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: false });
  expect([fixed.classList.contains('is-leaving'), kept.classList.contains('is-leaving')]).toEqual([false, true]);
  w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: true });
  vi.advanceTimersByTime(150);
  expect([w.App.streamReveal.rewrite.mock.calls.length, w.renderStoredAuditMarks.mock.calls.length]).toEqual([0, 0]);
  expect(body.textContent).toBe(ORIGINAL);
  vi.advanceTimersByTime(100);
  expect([w.App.streamReveal.rewrite.mock.calls.length, w.renderStoredAuditMarks.mock.calls.length]).toEqual([1, 1]);
  expect(body.textContent).toBe(CORRECTED);
  // A pass that checks again keeps its grey: the waiting render is dropped.
  const again = feedbackSetup();
  again.window.renderAuditChecking = w.renderAuditChecking;
  again.window.App.agentReview.render(again.body, feedbackReview('checking'), { key: 't1', ended: false });
  again.window.App.agentReview.render(again.body, feedbackReview('done'), { key: 't1', ended: false });
  const checking = feedbackReview('checking');
  checking.audit.feedback.findings[0].id = 's3';
  again.window.App.agentReview.render(again.body, checking, { key: 't1', ended: false });
  vi.advanceTimersByTime(1000);
  expect(again.window.renderStoredAuditMarks).not.toHaveBeenCalled();
  expect(again.body.querySelectorAll('.is-agent-checking.is-leaving')).toHaveLength(0);
  vi.useRealTimers();
});

// A note whose words the answer does not hold (audit.unplaced; here a row a
// reviewer quoted from a table the answer does not have): no list under the
// answer, but a passage among the others under Notes, its quote as words, and
// one count for it on Notes, in the line under the row and in the reader.
it('lists a note without a place under Notes like the others, its quoted Markdown as words', () => {
  const { window: w, document: d, body } = feedbackSetup();
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  const done = feedbackReview('done');
  done.audit.unplaced = [{ model: 'OpenAI', kind: 'doubtful', mark: 3, quote: '| **Support** | Only by e-mail, `48 h` |',
    note: 'There is a chat as well.' }];
  w.App.agentReview.render(body, done, { key: 't1', ended: true });
  const row = d.querySelector('.agent-review');
  expect(row.querySelector('.consensus-claims-fallback')).toBeNull();
  expect(row.textContent).not.toContain('There is a chat as well.');
  // 1 corrected note + 2 open (the disputed one and the one without a place).
  expect(notesCell(d).getAttribute('aria-label')).toBe('3 notes');
  expect(d.querySelector('.agent-review-findings')).toBeNull();
  notesCell(d).click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.querySelector('.agent-evidence-status').textContent).toBe('1 sentence improved · 2 notes open');
  expect([...panel.querySelectorAll('.agent-audit-tally > span')].map(span => span.textContent)).toEqual(['2 doubtful']);
  expect([...panel.querySelectorAll('h5')].map(head => head.textContent)).toEqual(['Corrected by the agent']);
  const passages = [...panel.children].filter(child => child.matches('.agent-audit-passage'));
  expect(passages.map(passage => passage.querySelector('q').textContent))
    .toEqual(['The arena opened in 80 AD.', 'Support · Only by e-mail, 48 h']);
  const note = passages[1].querySelector('.agent-audit-note');
  expect([note.querySelector('.agent-audit-by > span:last-child').textContent, note.querySelector('.agent-audit-kind').textContent,
    note.querySelector('.agent-audit-text').textContent]).toEqual(['GPT', 'Doubtful', 'There is a chat as well.']);
  // The head above the answer counts the same open notes.
  const head = d.createElement('div');
  w.App.agentReview.renderActivity(head, done, CORRECTED, { ended: true });
  expect(head.querySelector('.agent-activity-check').textContent)
    .toBe('3 notes · 1 sentence improved');
});

// Quotes in the reader read as words, never as Markdown.
it('shows a quoted table row, list item, heading or link as plain words', () => {
  const { window: w, document: d, body } = feedbackSetup();
  const review = feedbackReview('done');
  review.audit.unplaced = [
    '| **Kontrolle / Erweiterbarkeit** | Keine: eigene Plattform, eigene Regeln |',
    '| A | B |\n| --- | --- |\n| 1 | 2 \\| 3 |', '- **Vorlagen**: viele', '## Fazit', '1. Schritt [eins](https://example.org/eins)',
    'snake_case bleibt, *betont* nicht', '> Preis * Menge = Umsatz',
  ].map((quote, index) => ({ model: 'OpenAI', kind: 'incomplete', mark: 10 + index, quote, note: `Note ${index}.` }));
  w.App.agentReview.render(body, review, { key: 't1' });
  notesCell(d).click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  const quotes = [...panel.querySelectorAll('.agent-audit-passage > q')].map(q => q.textContent);
  expect(quotes.slice(1)).toEqual(['Kontrolle / Erweiterbarkeit · Keine: eigene Plattform, eigene Regeln',
    'A · B · 1 · 2 | 3', 'Vorlagen: viele', 'Fazit', 'Schritt eins', 'snake_case bleibt, betont nicht', 'Preis * Menge = Umsatz']);
});

it('lands a correction only once the reader lets go of a selection in the answer', () => {
  const { window: w, document: d, body } = feedbackSetup();
  // As markdown-stream.js: a body that shows its text unmarked is not rendered again.
  w.isPlainMarkdown = (el, md) => el.textContent === md;
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  const range = d.createRange();
  range.setStart(body.firstChild, 13);
  range.setEnd(body.firstChild, 21);
  w.getSelection().removeAllRanges();
  w.getSelection().addRange(range);
  w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: false });
  // The text under the selection stays, and so does the selection.
  expect(body.textContent).toBe(ORIGINAL);
  expect(w.getSelection().toString()).toBe('18 euros');
  expect(w.renderStoredAuditMarks).not.toHaveBeenCalled();
  expect(d.querySelector('.agent-review-status').textContent).toBe('Reviewing the answer…');
  expect(d.querySelector('.agent-review-findings')).toBeNull();
  expect(w.App.agentReview.shownText(body, ORIGINAL)).toBe(ORIGINAL);
  // While it is held, nothing lands.
  d.dispatchEvent(new w.Event('selectionchange'));
  expect(body.textContent).toBe(ORIGINAL);
  w.getSelection().removeAllRanges();
  d.dispatchEvent(new w.Event('selectionchange'));
  expect(body.textContent).toBe(CORRECTED);
  expect(w.App.streamReveal.rewrite).toHaveBeenCalledTimes(1);
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
});

it('says that a correction came to nothing, and shows the review as it is', () => {
  const { window: w, document: d, body } = feedbackSetup();
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  // Failed or out of time: the findings stay open, the marks as without the setting.
  const skipped = feedbackReview('skipped');
  w.App.agentReview.render(body, skipped, { key: 't1', ended: false });
  expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  expect(w.renderStoredAuditMarks.mock.calls[0][1].claims).toHaveLength(2);
  expect(body.textContent).toBe(ORIGINAL);
  expect(w.App.streamReveal.rewrite).not.toHaveBeenCalled();
  // The head says what is open; nothing under the row.
  expect(d.querySelector('.agent-review-findings')).toBeNull();
  expect(w.App.agentReview.headNote(skipped, true).parts).toEqual(['checked by OpenAI and Anthropic', '2 notes open']);
  // Its reason stays in the record; no error word.
  expect(d.querySelector('.agent-review').textContent).not.toMatch(/time|skipped|fail|error|possible/i);
  // The activity still names the step for what it was.
  expect(w.App.agentReview.correctionUnchecked(skipped)).toBe(true);
  // The same reason applies to both passages and stands once above them.
  notesCell(d).click();
  const panel = w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences');
  expect(panel.querySelector('.agent-evidence-status').textContent).toBe('Not refined · 2 notes open');
  expect(panel.querySelectorAll('.agent-audit-unchecked')).toHaveLength(1);
  expect(panel.querySelector(':scope > .agent-audit-unchecked').textContent)
    .toBe('Not checked by the agent: the correction did not finish.');
  // The user's own Stop is said as such, where the notes stand.
  const stopped = feedbackReview('skipped');
  stopped.audit.feedback.skipped = 'stopped';
  w.App.agentReview.render(body, stopped, { key: 't1', ended: true });
  expect(w.App.agentReview.headNote(stopped, true).parts).toEqual(['checked by OpenAI and Anthropic', '2 notes open']);
  notesCell(d).click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences')
    .querySelector('.agent-evidence-status').textContent).toBe('Correction stopped · 2 notes open');
  expect(w.App.agentReview.correctionUnchecked(stopped)).toBe(false);
  // A pass with nothing to check says nothing.
  const quiet = feedbackReview('live');
  quiet.audit.feedback.status = 'done';
  w.App.agentReview.render(body, quiet, { key: 't1', ended: true });
  notesCell(d).click();
  expect(w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('differences')
    .querySelector('.agent-evidence-status')).toBeNull();
});

// Copy, Watch and Share are placed by the turn's projection (answer-copy.js,
// watch.js, share-dialog.js). A render of the review's own after it (the
// grey leaving once the agent's pass is through, a held correction) left the
// row without them under every corrected answer.
it('keeps the answer\'s actions in the row through a render of its own', () => {
  const { window: w, document: d, body } = feedbackSetup();
  w.App.agentReview.render(body, feedbackReview('checking'), { key: 't1', ended: false });
  const row = d.querySelector('.agent-review');
  const actions = ['agent-copy-pill', 'agent-watch-pill', 'agent-share-pill'].map(name => {
    const pill = d.createElement('button');
    pill.className = `consensus-share-pill ${name}`;
    return pill;
  });
  row.querySelector('.agent-evidence-links').after(...actions);
  w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: true });
  expect(d.querySelector('.agent-review')).toBe(row);
  expect([...row.children].filter(child => child.matches('.consensus-share-pill'))).toEqual(actions);
  expect(row.querySelector('.agent-evidence-links').nextElementSibling).toBe(actions[0]);
});

it('shows the marks of a run that ended before the agent\'s pass was through', () => {
  for (const evidence of [{ key: 't1', ended: true }, { key: 't1' }]) {
    const { window: w, body } = feedbackSetup();
    w.App.agentReview.render(body, feedbackReview('checking'), evidence);
    expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  }
});

it('opens a corrected answer after a reload as it stands, without the light', () => {
  // Saved with the corrected text, or a copy that still names the first one.
  for (const shown of [CORRECTED, ORIGINAL]) {
    const { window: w, body } = feedbackSetup();
    w.injectMarkdown(body, shown);
    body.dataset.markdown = shown;
    w.App.agentReview.render(body, feedbackReview('done'), { key: 't1', ended: true });
    expect(body.textContent).toBe(CORRECTED);
    expect(w.App.streamReveal.rewrite).not.toHaveBeenCalled();
    expect(w.renderStoredAuditMarks).toHaveBeenCalledTimes(1);
  }
});

it('takes the corrected text for a reviewed answer that failed afterwards', () => {
  const { window: w } = setup();
  const done = feedbackReview('done');
  expect(w.App.agentReview.failureNote({ error: 'x' }, done, ORIGINAL)).toBe('');
  expect(w.App.agentReview.failureNote({ error: 'x' }, done, 'Something else.')).not.toBe('');
});
