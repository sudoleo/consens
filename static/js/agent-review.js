// Agent evidence uses the same reader, formatted answers and markers as Consensus.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // The comparison mode's answer check, for older saved turns (the Agent's
  // one mode has its reviewers review, renderAudit below).
  // "off": the answer check was switched off then, so no judge ran; the line
  // says why the answer has no marks.
  // One word per state of the answer check, the same everywhere (App.words).
  const W = App.words || {};
  const states = { required: "Answer check pending", running: W.checking || "Checking the answer…", succeeded: W.checked || "Checked",
    partial: W.partlyChecked || "Partly checked", failed: "Answer check failed", cancelled: "Answer check stopped", missing: "Not checked",
    off: W.checkOff || "Answer check off" };
  // Some older saved turns did not check the answer of a comparison that
  // checked a pasted text (`skipped`).
  const PASSAGE_CHECKED = "passage_checked";
  const PASSAGE_NOTE = "Your text was checked sentence by sentence; the result is shown above the answer.";
  const OFF_NOTE = "The answer check was switched off when this answer was written, so it was not checked against the model answers.";
  // Short, calm reasons for one model call that ended without a result. The
  // provider's own error text never reaches the page (see provider_failure).
  const reasons = { provider_rate_limited: 'the provider was busy', provider_timeout: 'the provider stopped responding',
    provider_unavailable: 'the model was unavailable at its provider', provider_access: 'the provider declined the request',
    provider_rejected: 'the provider rejected the request', model_declined: 'the model declined the request',
    storage_unavailable: 'our database wasn’t responding',
    output_limit: 'it used its whole output allowance before finishing',
    empty_answer: 'it stopped twice without writing an answer',
    late_cutoff: 'it was still writing when the answer was finished', stopped: 'the answer was stopped' };
  function failureReason(failure) {
    return reasons[failure?.code] || 'no complete answer arrived';
  }
  // The answer text is fixed and its review finished (or was switched off)
  // before the run ended. In audit mode a fixed answer is complete whatever
  // became of its review: their final round starts only once it is written.
  function reviewedAnswer(review, raw) {
    const version = review?.versions?.find(v => v.id === review.answer_version);
    // The text the agent corrected since stands for its correction.
    const correction = correctionOf(review, raw);
    if (correction) raw = correction.to.text;
    const settled = isAudit(review) ? !['required', 'running'].includes(review.status)
      : ['succeeded', 'partial', 'off'].includes(review?.status);
    return Boolean(version && typeof raw === 'string' && raw.trim() && raw === version.text
      && version.hash === review.answer_hash && settled);
  }
  // The note under an answer whose run did not finish cleanly. A complete,
  // checked answer needs none: whatever failed afterwards changes nothing the
  // reader relies on. Otherwise one calm sentence, never a provider message.
  function failureNote(failure, review, raw) {
    const message = failure?.error || failure?.message || '';
    // The head says that it was stopped ("Stopped after 3s").
    const stopped = (failure?.code || failure?.error_code) === 'cancelled';
    if (typeof raw !== 'string' || !raw.trim()) {
      // Before the answer: only what the reviewers had found by then.
      const notes = isAudit(review) && stopped ? auditCount(review.audit) : 0;
      if (stopped && !notes) return '';
      if (notes) return notes === 1 ? 'Stopped. The reviewers had 1 note by then.' : `Stopped. The reviewers had ${notes} notes by then.`;
      return message;
    }
    if (stopped || reviewedAnswer(review, raw)) return '';
    return 'This answer may be incomplete because it ended early. Everything received has been saved, and you can ask again at any time.';
  }
  // A response that ended at one of its per-message limits wrote its answer
  // from what it had (agent_delegation.py WRAP_UP_REASONS). The app says
  // which limit in its own words: otherwise the stop reads as an answer the
  // agent chose to give, and the reader cannot tell that a follow-up goes on
  // with the work. ``resume``: whether it can (not on a used-up day, nor
  // after tool requests that kept failing).
  const WRAP_UPS = {
    steps: 'This response reached its step limit.',
    time: 'This response reached its time limit.',
    context: 'This response reached the model’s context limit.',
    repeat: 'This response ended because the model repeated the same step without progress.',
    invalid: 'This response ended because the model’s tool requests kept failing.',
    tools: 'This response ended because the tools it needed kept failing.',
    allowance: 'This response ended early because the day’s allowance was nearly used up.',
  };
  function wrapUpNote(turn) {
    const answered = turn?.status === 'completed' || turn?.agent_answer_fixed === true;
    const reason = answered && !turn.agent_failure ? turn.agent_wrap_up?.reason : '';
    const text = WRAP_UPS[reason];
    return text ? { text, reason, resume: !['allowance', 'invalid'].includes(reason) } : null;
  }
  // The agreement score under an Agent answer: the same number and words as
  // the Consensus verdict (consensus-insights.js), set quietly in the
  // evidence row. Only the number carries the traffic-light colour. Settings
  // decide how much shows: body.agreement-score-hidden keeps the words,
  // body.agreement-verdict-hidden removes it (agent-chat.css).
  function agreementLevel(score) {
    return score >= 85 ? 'High agreement' : score >= 65 ? 'Strong agreement' : score >= 40 ? 'Partial agreement'
      : score >= 20 ? 'Low agreement' : 'Very low agreement';
  }
  function agreementNode(check, modelCount) {
    const agreement = check?.differences_data?.agreement;
    if (!agreement || typeof agreement.score !== 'number' || agreement.coverage_status === 'insufficient') return null;
    const score = Math.max(0, Math.min(100, Math.round(agreement.score)));
    const level = agreementLevel(score);
    const el = node('span', 'agent-agreement');
    el.dataset.tone = score >= 65 ? 'calm' : score >= 40 ? 'warn' : 'alert';
    el.title = (modelCount === 1 ? `${level}: agreement score ${score}/100 across 1 model. `
      : `${level}: agreement score ${score}/100 across ${modelCount} models. `)
      + 'Model agreement compares perspectives; it is not independent fact checking.';
    const value = node('span', 'agent-agreement-score');
    value.append(node('span', 'agent-agreement-num', String(score)), node('span', 'agent-agreement-unit', '/100 agreement'));
    el.append(value, node('span', 'agent-agreement-level', level));
    return el;
  }
  const activityContexts = new WeakMap();
  // The live run renders evidence only once, from its final review object; an
  // activity card built from the streamed review finds its context by key.
  const contextsByKey = new Map();
  // The notes' context of a rendered review (auditContext), for its activity card.
  const auditContexts = new WeakMap();
  function currentCheck(review, comparison, raw) {
    const version = review?.versions?.find(v => v.id === review.answer_version);
    const check = review?.checks?.find(c => c.comparison_id === comparison.id);
    return version && raw === version.text && version.hash === review.answer_hash
      && check?.answer_hash === version.hash && check?.basis_hash === comparison.basis_hash ? check : null;
  }
  function checkIssues(comparison, check) {
    // No check ran (answer check off): no limit of a check to explain. The
    // reader still lists models without an answer (evidenceStatus).
    if (!check || check.status === 'off') return [];
    let issues = check.issues;
    if (!Array.isArray(issues)) {
      // Older saved turns already contain judge coverage, but no issue list.
      issues = [];
      if (comparison.failed_models?.length) issues.push({code: 'models_unavailable', count: comparison.failed_models.length});
      const data = check.differences_data;
      if (data?.judges) {
        if (!data.judges.differences) issues.push({code: 'differences_unavailable'});
        if (!data.judges.coverage) issues.push({code: 'coverage_unavailable'});
        else if (data.judges.coverage.missing) issues.push({code: 'sentences_unchecked', count: data.judges.coverage.missing});
        for (const code of ['unindexed_sentences', 'truncated_answers']) {
          if (data.evidence_coverage?.[code]) issues.push({code, count: data.evidence_coverage[code]});
        }
      } else if (check.status === 'partial') issues.push({code: 'incomplete'});
    }
    return [...issues];
  }
  function issueText(issue) {
    const n = issue.count;
    return ({models_unavailable: n === 1 ? '1 comparison model returned no usable answer; the check uses the remaining answers'
        : `${n} comparison models returned no usable answer; the check uses the remaining answers`,
      insufficient_answers: 'Fewer than two complete model answers arrived, so no comparison was possible',
      differences_unavailable: 'The answer check couldn’t look for disagreements, so none are marked',
      coverage_unavailable: 'The answer check couldn’t compare each sentence, so none is marked as supported',
      sentences_unchecked: n === 1 ? '1 sentence could not be checked' : `${n} sentences could not be checked`,
      unindexed_sentences: n === 1 ? '1 sentence fell outside the answer check' : `${n} sentences fell outside the answer check`,
      truncated_answers: 'Some model answers were too long to check in full',
      incomplete: 'The saved check is incomplete'})[issue.code] || 'The check is incomplete';
  }
  function statusText(state, issues) {
    if (!['succeeded', 'partial'].includes(state)) return states[state] || states.partial;
    if (issues.length && issues.every(i => i.code === 'models_unavailable')) {
      const n = issues.reduce((total, i) => total + i.count, 0);
      return n === 1 ? `${states.succeeded} · 1 model without an answer` : `${states.succeeded} · ${n} models without an answer`;
    }
    return issues.length ? states.partial : states[state];
  }
  // The line under the answer speaks only when it changes how far the reader
  // can rely on the marks. A finished check, or one that simply had fewer
  // answers to work with, needs no words: the marks and counts say enough.
  // Nor does a check the reader switched off: repeating "off" under every
  // answer reads like a warning (the reader and the activity still say it).
  const decisive = new Set(['insufficient_answers', 'differences_unavailable', 'coverage_unavailable']);
  function summaryText(state, issues) {
    if (state === 'off') return '';
    if (!['succeeded', 'partial'].includes(state)) return states[state] || states.partial;
    const codes = new Set(issues.map(i => i.code).filter(code => decisive.has(code)));
    if (codes.has('insufficient_answers')) return 'Not compared · fewer than two models answered';
    if (codes.has('differences_unavailable')) return 'Disagreements not checked';
    return codes.size ? states.partial : '';
  }
  // The reader's status is one quiet line: how many models answered and how
  // far the check got. Missing models, late answers and minor gaps sit behind
  // it as a disclosure instead of five stacked sentences.
  function checkWord(state, issues) {
    if (!['succeeded', 'partial'].includes(state)) return states[state] || states.partial;
    if (!issues.length) return state === 'succeeded' ? 'Checked' : states.partial;
    return issues.every(i => i.code === 'models_unavailable') ? 'Checked' : states.partial;
  }
  // Above the findings only what they cannot say themselves: a missing
  // model, a check still running or incomplete. A complete check gets no
  // line at all (null): "4 models answered · Checked" only confused.
  function evidenceStatus(comparison, answers, check, state, issues) {
    const unavailable = check ? comparison.failed_models || [] : [];
    const total = answers.length + unavailable.length;
    const word = checkWord(check?.status || state, issues);
    const parts = [unavailable.length ? `${answers.length} of ${total} models answered` : '', word === 'Checked' ? '' : word];
    const details = [];
    for (const model of unavailable) details.push(model.partial_text
      ? `${model.label}: stopped before it finished, ${failureReason(model.failure)}. Its partial answer is under Answers, not in the check.`
      : `${model.label}: no answer, ${failureReason(model.failure)}.`);
    // Arrived after the answer was written: shown, but neither in the text nor in its check.
    const late = check ? answers.filter(a => a.late).map(a => a.model?.label || a.provider_label || a.provider) : [];
    if (late.length) details.push(`${late.join(', ')} answered after the answer was written. ${late.length === 1 ? 'Its answer is' : 'Their answers are'} under Answers, not part of the answer or its check.`);
    if (check) for (const issue of issues) {
      if (issue.code !== 'models_unavailable' && !decisive.has(issue.code)) details.push(issueText(issue) + '.');
    }
    // Notes on a complete check (an answer that came late) open under the count.
    if (details.length && !parts.some(Boolean)) parts[0] = total === 1 ? '1 model answered' : `${total} models answered`;
    // Part by part through App.t: the joined line has no entry of its own.
    const line = parts.filter(Boolean).map(part => window.App.t(part)).join(' · ');
    if (!line) return null;
    if (!details.length) return node('p', 'agent-evidence-status', line);
    const box = node('details', 'agent-evidence-status');
    box.append(node('summary', '', line));
    const list = node('ul', 'agent-evidence-status-detail');
    for (const text of details) list.append(node('li', '', text));
    box.append(list);
    return box;
  }
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  // What the comparison cards show. The streaming answer counts only through
  // whether a check belongs to it, a model's text only through being there:
  // both change on every tick while the agent writes, and rebuilding the cards
  // each time would swallow clicks on their buttons.
  const UNSHOWN_TEXT = new Set(['text', 'partial_text']);
  function activitySignature(review, raw) {
    const bound = (review?.comparisons || []).map(c => Boolean(currentCheck(review, c, raw)));
    return JSON.stringify([review, bound], (key, value) =>
      UNSHOWN_TEXT.has(key) && typeof value === 'string' ? value !== '' : key === 'claims' ? undefined : value);
  }
  // `options.ended`: false while the run (or its review) still goes on.
  function renderActivity(host, review, raw, options = {}) {
    if (isAudit(review)) return renderAuditActivity(host, review, options);
    const comparisons = review?.comparisons || [];
    host.hidden = !comparisons.length;
    // The buttons open the newest review's contexts, also when it rendered the same.
    host._activityReview = review;
    const signature = activitySignature(review, raw);
    if (host._activitySignature === signature) return;
    host._activitySignature = signature;
    host.replaceChildren();
    if (!comparisons.length) return;
    // The comparisons continue the timeline (agent-chat.css); the heading
    // stays for screen readers only.
    host.append(node('h3', 'visually-hidden', 'Comparison details'));
    comparisons.forEach((comparison, index) => {
      const card = comparisonCard(comparison, index);
      const answers = comparison.answers || [];
      const check = currentCheck(review, comparison, raw);
      const issues = checkIssues(comparison, check);
      const state = check?.status || (['running', 'failed', 'cancelled', 'missing'].includes(review.status) ? review.status : 'required');
      // The comparison checked a pasted text instead (check_text, older saved turns).
      const passageChecked = check?.skipped === PASSAGE_CHECKED;
      card.append(node('p', 'agent-activity-check', comparison.status === 'running' && !check
        ? 'Waiting for independent model answers.' : passageChecked ? PASSAGE_NOTE : statusText(state, issues)));
      const differences = check?.differences_data?.differences || [];
      if (differences.length) {
        const list = node('ul', 'agent-activity-findings');
        for (const difference of differences.slice(0, 3)) {
          const text = difference.claim || difference.consensus_anchor;
          if (!text) continue;
          // The label is translated on its own; the claim is model text.
          const item = node('li', '', difference.type === 'contradiction' ? 'Disagreement' : 'Difference');
          const claim = node('span', '', text);
          claim.setAttribute('data-i18n-skip', '');
          item.append(': ', claim);
          item.dataset.type = difference.type === 'contradiction' ? 'contradiction' : 'difference';
          list.append(item);
        }
        if (differences.length > 3) list.append(node('li', '', `${differences.length - 3} more in the detailed review.`));
        card.append(list);
      } else if (check?.status === 'succeeded' && Array.isArray(check.differences_data?.differences)) {
        card.append(node('p', '', 'The completed comparison check reported no differences.'));
      }
      for (const issue of issues) card.append(node('p', 'agent-activity-limitation', issueText(issue)));
      const actions = node('div', 'agent-activity-insight-actions');
      // Without a check there is no review to explore, only the sources.
      const explore = check?.status === 'off' ? ['sources', 'Explore sources'] : ['differences', 'Explore review and sources'];
      for (const [section, label] of [['answers', 'Read model answers'], explore]) {
        const button = node('button', 'consensus-tab', label); button.type = 'button';
        button.disabled = section === 'answers' ? !answers.length : !check;
        button.addEventListener('click', () => {
          const key = `agent-evidence:${comparison.id}`;
          const context = activityContexts.get(host._activityReview)?.find(c => c.key === key) || contextsByKey.get(key);
          if (context) App.answerReader?.openContext(context, { section, trigger: button });
        });
        actions.append(button);
      }
      card.append(actions); host.append(card);
    });
  }
  // A comparison's card in the activity: which models answered what, and
  // who did not. Its check (comparison mode) or its button follow.
  function comparisonCard(comparison, index) {
    const card = node('section', 'agent-activity-insight');
    const answers = comparison.answers || [], missing = comparison.failed_models || [];
    // Whole sentences: the page translates a text as one (docs/i18n.md).
    const number = index + 1, count = answers.length;
    card.append(node('h4', '', comparison.status === 'running' ? `Comparison ${number} · Collecting answers…`
      : count === 1 ? `Comparison ${number} · 1 model answer` : `Comparison ${number} · ${count} model answers`));
    if (comparison.question) card.append(node('p', 'agent-activity-focus', comparison.question));
    if (comparison.reason) card.append(node('p', '', comparison.reason));
    const names = answers.map(a => a.model?.label || a.provider_label || a.provider).filter(Boolean);
    if (names.length) card.append(node('p', 'agent-activity-models', `Models: ${names.join(', ')}`));
    const unfinished = missing.filter(m => m.partial_text), silent = missing.filter(m => !m.partial_text);
    if (silent.length) card.append(node('p', '', `Did not respond: ${silent.map(m => m.label || m.model).join(', ')}`));
    if (unfinished.length) card.append(node('p', '', `Stopped before finishing: ${unfinished.map(m => m.label || m.model).join(', ')} (kept as incomplete)`));
    const pending = comparison.pending_models || [];
    if (pending.length) card.append(node('p', '', `Still answering: ${pending.map(m => m.label || m.model).join(', ')}`));
    return card;
  }
  // The comparisons of an audit-mode turn (compare_models): their answers
  // advise the agent, no judge checks them, so a card offers only to read
  // them. Before the review's card: they came while the agent worked.
  function adviceCards(host, review) {
    (review.comparisons || []).forEach((comparison, index) => {
      const card = comparisonCard(comparison, index);
      const answers = comparison.answers || [];
      if (comparison.status === 'running' && !answers.length) {
        card.append(node('p', 'agent-activity-check', 'Waiting for independent model answers.'));
      }
      const actions = node('div', 'agent-activity-insight-actions');
      const button = node('button', 'consensus-tab', 'Read model answers'); button.type = 'button';
      button.disabled = !answers.length;
      button.addEventListener('click', () => {
        // The row's context (with the turn's sources) first; built here only
        // before the row exists.
        const current = host._activityReview, key = `agent-evidence:${comparison.id}`;
        const context = activityContexts.get(current)?.find(c => c.key === key) || contextsByKey.get(key)
          || adviceContexts(current).find(c => c.key === key);
        if (context) App.answerReader?.openContext(context, { section: 'answers', trigger: button });
      });
      actions.append(button); card.append(actions); host.append(card);
    });
  }
  // The links a markdown text carries, parsed once per text, else every open
  // of a chat and every review update runs marked and DOMPurify again over
  // each turn's answer and all its model answers. The cache
  // holds the newest texts up to a size, so a streaming answer's many
  // intermediate versions push out only themselves over time.
  const textLinks = new Map();
  let textLinkChars = 0;
  function linksOf(text) {
    const known = textLinks.get(text);
    if (known) return known;
    const links = [];
    const template = document.createElement('template');
    template.innerHTML = window.DOMPurify.sanitize(window.marked.parse(text));
    for (const link of template.content.querySelectorAll('a[href]')) {
      if (link.closest('code, pre') || link.querySelector('img, svg')) continue;
      const preceding = link.previousSibling?.textContent || '';
      const title = /^https?:\/\//i.test(link.textContent)
        ? preceding.match(/(?:^|[.,;:\n])\s*([^()[\]\n,;:]{1,100}?)\s*\($/)?.[1]?.trim() || link.textContent
        : link.textContent;
      links.push({ url: link.getAttribute('href'), title });
    }
    textLinks.set(text, links);
    textLinkChars += text.length;
    while (textLinks.size > 1 && (textLinks.size > 160 || textLinkChars > 2_000_000)) {
      const oldest = textLinks.keys().next().value;
      textLinkChars -= oldest.length;
      textLinks.delete(oldest);
    }
    return links;
  }
  function safeSources(answers) {
    const sources = new Map();
    for (const answer of answers || []) {
      const citations = [...(answer.sources || [])];
      if (typeof answer.text === 'string' && answer.text && window.marked?.parse && window.DOMPurify) {
        citations.push(...linksOf(answer.text));
      }
      for (const source of citations) {
        try {
          const url = new URL(source.url);
          if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
          url.hash = '';
          if (!sources.has(url.href)) sources.set(url.href, { ...source, url: url.href, title: source.title || url.hostname });
        } catch (_) { /* Invalid citation. */ }
      }
    }
    return [...sources.values()];
  }
  // The server's match form of a URL (agent_read_source.url_key): any
  // scheme as https, host case-insensitive, no trailing slash, no fragment.
  function readKey(value) {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      return `https://${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '') || '/'}${url.search}`;
    } catch (_) { return ''; }
  }
  // Sources the agent opened itself (read_source) and really read, also by
  // the grounding redirect an answer cited.
  function readUrls(review) {
    const keys = new Set();
    for (const item of Array.isArray(review?.read_sources) ? review.read_sources : []) {
      if (item?.status !== 'completed') continue;
      for (const url of [item.url, item.cited_url]) {
        const key = readKey(url);
        if (key) keys.add(key);
      }
    }
    return keys;
  }
  function sourcePanel(sources, read = new Set()) {
    const panel = node('div', 'agent-evidence-panel');
    const list = node('ol', 'answer-reader-sources');
    for (const source of sources) {
      const li = node('li'); const link = node('a', '', source.title);
      link.href = source.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; li.append(link);
      if (read.size && read.has(readKey(source.url))) li.append(' ', node('span', 'agent-source-read', 'Read by the agent'));
      list.append(li);
    }
    panel.append(sources.length ? list : node('p', 'agent-review-note', 'No source URLs were supplied for this answer.'));
    return panel;
  }
  // One comparison's answers as the reader lists them. ``audit``: the
  // answers of compare_models in audit mode, which no judge checks.
  function readerAnswers(comparison, audit = false) {
    return [
      ...(comparison.answers || []).map(a => ({ provider: a.provider_label || a.provider, model: a.model?.model, label: a.model?.label || a.provider,
        text: a.text, sources: safeSources([a]), sourceReferences: 'agent', status: "complete",
        ...(a.truncated ? { badge: 'Cut off', note: 'Stopped at its output limit, so its end is missing. It is used as a shortened answer.' } : {}) })),
      // Text a model wrote before it stopped stays readable, marked, and
      // outside the answer and its check.
      ...(comparison.failed_models || []).map((m, i) => m.partial_text
        ? { provider: `unavailable-${i}`, model: m.model, label: m.label, text: m.partial_text, status: "incomplete",
            sources: safeSources([{ text: m.partial_text }]), sourceReferences: 'agent',
            error: audit ? `Stopped before it finished: ${failureReason(m.failure)}. Not used for the answer.`
              : `Stopped before it finished: ${failureReason(m.failure)}. Not used for the answer or its check.` }
        : { provider: `unavailable-${i}`, model: m.model, label: m.label,
        text: "", status: comparison.status === "cancelled" ? "canceled" : "error",
        error: `No answer from this model: ${failureReason(m.failure)}. The comparison uses the other answers.`, sources: [] })
    ];
  }
  // The answers of compare_models in audit mode: one
  // reader context per comparison, its answers and the sources, no review
  // (the reviewers' notes have their own, auditContext). Under the keys of
  // comparison mode, so the agent panel opens a model's answer the same way
  // (agent-delegation.js openInReader). Without the turn's sources (the
  // activity, before the row) those the answers cite.
  function advised(review) {
    return (review?.comparisons || []).some(c => (c.answers || []).length);
  }
  function adviceContexts(review, turnSources = null) {
    const comparisons = (review?.comparisons || []).filter(c => (c.answers || []).length || (c.failed_models || []).length);
    const sources = turnSources || safeSources(comparisons.flatMap(c => c.answers || []));
    const contexts = comparisons.map(comparison => {
      const question = String(comparison.question || '');
      const context = { key: `agent-evidence:${comparison.id}`, question, scopeLabel: 'Comparison focus',
        contextLabel: question.length > 64 ? question.slice(0, 61) + '…' : question,
        sections: ['answers', 'sources'], contextGroup: () => contexts, answers: readerAnswers(comparison, true),
        renderPanel: () => sourcePanel(sources, readUrls(review)) };
      contextsByKey.delete(context.key); contextsByKey.set(context.key, context);
      return context;
    });
    while (contextsByKey.size > 64) contextsByKey.delete(contextsByKey.keys().next().value);
    activityContexts.set(review, contexts);
    return contexts;
  }
  // The glyphs of the row under an answer. The reviewers' notes have their
  // own (a note in the margin): the fork means a contradiction between
  // models, and reviewers comment, they do not contradict.
  const GLYPHS = {
    differences: 'M12 20v-7M12 13 5 6M12 13l7-7M5 11V6h5M14 6h5v5',
    answers: 'M4 4h12v10H8l-4 4V4ZM16 8h4v12l-4-4h-4',
    sources: 'M14 3H5v18h14V8ZM14 3v5h5M8 12h8M8 16h6',
    notes: 'M6 4h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-8l-5 4v-4.2A3 3 0 0 1 3 14V7a3 3 0 0 1 3-3ZM8 9h8M8 12.5h5',
  };
  // A cell's count is read with its word, "4 notes": on a phone the row
  // shows the glyph and the number only, so this is all a screen reader
  // has. A whole sentence for one and for many (docs/i18n.md); a word
  // without its own goes through App.t first, so it is never read in
  // English on a German page.
  const COUNTED = {
    Notes: count => count === 1 ? App.t('1 note') : App.t('{count} notes', { count }),
    Sources: count => count === 1 ? App.t('1 source') : App.t('{count} sources', { count }),
    Answers: count => count === 1 ? App.t('1 answer') : App.t('{count} answers', { count }),
    Contradictions: count => count === 1 ? App.t('1 contradiction') : App.t('{count} contradictions', { count }),
    Differences: count => count === 1 ? App.t('1 difference') : App.t('{count} differences', { count }),
  };
  const countedLabel = (label, count) => COUNTED[label]?.(count) ?? `${App.t(label, null, 'answer tabs')} ${count}`;
  function evidenceButton(section, label, count, glyph = section, cls = 'consensus-tab agent-evidence-link') {
    const button = node('button', cls);
    // "Review" names the place of the answer check here, not an action:
    // German reads it as „Widersprüche“ (docs/i18n.md, context).
    button.dataset.i18nContext = 'answer tabs';
    button.type = 'button';
    button.dataset.section = section;
    button.dataset.glyph = glyph;
    button.setAttribute('aria-controls', 'modelAnswerReader');
    button.setAttribute('aria-label', count === null ? label : countedLabel(label, count));
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.classList.add('agent-evidence-icon');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(icon.namespaceURI, 'path');
    path.setAttribute('d', GLYPHS[glyph] || GLYPHS[section]);
    icon.append(path);
    button.append(icon, node('span', 'consensus-tab-label', label));
    if (count !== null) button.append(node('span', 'consensus-tab-count', String(count)));
    return button;
  }
  const actionOpener = button => App.answerCopy?.opener?.(button) || button;
  function sourceAction(sources, host) {
    const button = evidenceButton('sources', 'Sources', sources.length);
    if (App.sourceRefs?.stack) {
      const sites = App.sourceRefs.stack(sources, host._sourceSites);
      host._sourceSites = sites;
      if (sites.childElementCount) button.prepend(sites);
    }
    return button;
  }
  // The same cells back both the evidence row and its action menu.
  function evidenceNav() {
    const nav = node('nav', 'consensus-footer-tabs agent-evidence-links agent-evidence-grid');
    nav.setAttribute('aria-label', 'Explore answer evidence');
    return nav;
  }
  // An answer that never came (stopped before it was written): what happened
  // and Retry stand first, under the activity; the notes follow.
  function rowAnchor(body, raw) {
    if (typeof raw !== 'string' || !raw.trim()) {
      // The live notice and its Retry, or a saved turn's note (thread-history.js).
      const notice = [...(body.parentElement?.querySelectorAll(':scope > .agent-answer-error:not([hidden]), '
        + ':scope > .agent-answer-error-actions:not([hidden]), :scope > p.agent-review-note') || [])].pop();
      if (notice) return notice;
    }
    return App.answerTail?.(body) || body;
  }
  function placeRow(body, host, raw) {
    const anchor = rowAnchor(body, raw);
    if (anchor.nextElementSibling !== host) anchor.after(host);
  }
  // The first time a live answer receives marks they stroke on in reading
  // order, like a marker pen going over the text (the landing page's gesture).
  // Each mark has its moment (``body._revealAt``, by its words): the marks of
  // a reviewer that finishes later stroke on when they arrive, beside those
  // already standing, which stay as they are. A re-render (a fresh DOM when
  // the run ends) continues every stroke where it was, through negative
  // delays, instead of restarting it.
  const MARKS = '.cx-claim:is(.is-thin, .is-unanimous, .is-minor, .is-split, .is-major)';
  const REVEAL_STROKE_MS = 900;
  function revealMarks(body, hash) {
    // Marks hidden by the highlight setting (all markers off, or e.g. green
    // ones filtered out) neither animate nor take a place in the sequence.
    const visible = el => !el.classList.contains('is-marker-filtered');
    const moving = document.body.classList.contains('consensus-markers-hidden') ? []
      : [...body.querySelectorAll(`${MARKS}, .claim-badge`)].filter(visible);
    const marks = moving.filter(el => el.matches(MARKS));
    if (!marks.length) return;
    const now = performance.now();
    if (body._revealedMarks !== hash) {
      body._revealedMarks = hash;
      body._revealAt = new Map();
      body._revealNext = 0;
    }
    const still = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const fresh = marks.filter(el => !body._revealAt.has(el.textContent));
    // New marks follow one another from now on, or from the end of a
    // sequence still under way.
    const compact = document.documentElement.classList.contains('native-chat')
      || window.matchMedia?.('(min-width: 641px)').matches;
    const stroke = compact ? (App.motion?.ms('sheet') ?? 240) : REVEAL_STROKE_MS;
    const step = Math.min(compact ? 16 : 38, stroke / Math.max(1, fresh.length));
    let at = Math.max(now, body._revealNext || 0);
    for (const el of fresh) {
      body._revealAt.set(el.textContent, still ? -Infinity : at);
      at += step;
    }
    if (fresh.length && !still) body._revealNext = at;
    const end = Math.max(...marks.map(el => body._revealAt.get(el.textContent))) + stroke;
    if (!(end > now)) return; // Every stroke is over: the marks stand.
    let start = now;
    for (const el of moving) {
      if (el.matches(MARKS)) start = body._revealAt.get(el.textContent);
      // A node that carries its delay already is mid-stroke: left alone.
      if (el.style.getPropertyValue('--cx-reveal-delay')) continue;
      // Long over (a mark that stood before these): far enough back that it never strokes again.
      const badgeDelay = compact ? 60 : 260;
      const delay = Number.isFinite(start) ? Math.round((el.matches(MARKS) ? start : start + badgeDelay) - now) : -60000;
      el.style.setProperty('--cx-reveal-delay', `${Math.max(delay, -60000)}ms`);
    }
    body.classList.add('is-marks-revealing');
    clearTimeout(body._revealTimer);
    body._revealTimer = setTimeout(() => {
      // The stroke ends in the mark's own colour. Handing over to the plain
      // background must not run the marks' hover transition: every mark
      // blinked out and faded in again at once, like a second, faster reveal.
      body.classList.add('is-marks-settling');
      body.classList.remove('is-marks-revealing');
      for (const el of body.querySelectorAll('[style*="--cx-reveal-delay"]')) el.style.removeProperty('--cx-reveal-delay');
      void body.offsetWidth;
      body.classList.remove('is-marks-settling');
    }, Math.max(0, end - now));
  }
  // Every source of the turn: search, the answer's links, comparison citations.
  function sourcesOf(body, review, evidence, raw) {
    // A source pill carries a favicon and may stand for several sources.
    return safeSources([evidence, ...(evidence.events || []), {text: raw}, { sources: [...body.querySelectorAll('a[href]')]
      .filter(a => !a.closest('code, pre, .md-picture') && (a.matches('.src-ref') || !a.querySelector('img, svg')))
      .flatMap(a => a.sourceGroup?.length ? a.sourceGroup.map(entry => entry.src).filter(Boolean)
        : [a.sourceData || {url: a.getAttribute('href'), title: a.textContent}]) },
      ...(review?.comparisons || []).flatMap(c => c.answers || []), ...(review?.versions || [])]);
  }
  // Marks are laid over the text the reader sees, never a new copy of it:
  // the answer is morphed back to its plain render (markdown-stream.js),
  // marked and turned into pills inside the nodes on screen, and a selection
  // the reader holds comes back where it was.
  function overText(body, raw, change) {
    const apply = () => {
      // The marks are redrawn: a hover card of one of them goes with it.
      App.claimPopover?.hidePreview?.(body);
      if (typeof raw === 'string' && !window.isPlainMarkdown?.(body, raw)) {
        if (window.morphMarkdown) window.morphMarkdown(body, raw); else window.injectMarkdown?.(body, raw, []);
      }
      change?.();
    };
    return window.keepTextSelection ? window.keepTextSelection(body, apply) : apply();
  }
  // --- The reviewers ---------------------------------------------------------
  // The reviewers followed the agent's work log and reviewed the fixed
  // answer (agent_audit.py): a reviewer's marks show as soon as its final
  // round is in, while the others still review (their marks join later, and
  // none goes away: AnswerAudit._show_early), through the shared markers
  // (renderStoredAuditMarks), and "Notes" opens their reviews in the reader,
  // with their notes on the work (log entries). No score and no Differences:
  // unmarked text means no objection.
  // Done: every reviewer ended, the notes can be read. Ended: also stopped
  // or never started; nothing is reviewing any more. "off": the account's
  // reviewers setting had none for this message:
  // switched off, or only for work in the workspace, which it did not use.
  const AUDIT_DONE = new Set(['succeeded', 'partial', 'failed']);
  const AUDIT_ENDED = new Set([...AUDIT_DONE, 'cancelled', 'missing', 'off']);
  // A fixed answer no reviewer followed by the account's setting gets none:
  // once it is fixed, no reviewer starts any more (agent_audit.py
  // `unreviewed`). The server says "off" only after the hand-over; the row
  // says it from the start, never "Reviewing the answer…" first.
  function unreviewedBySetting(review) {
    const audit = review?.audit;
    return isAudit(review) && Boolean(review.versions?.length) && Boolean(audit.setting) && audit.setting !== 'always'
      && !(audit.reviewers || []).length;
  }
  function unreviewed(review, long) {
    const workspace = review.audit?.setting === 'workspace';
    if (long) return workspace ? 'Not reviewed: the reviewers check only work in the workspace.'
      : 'Not reviewed: the reviewers were off for this message.';
    return workspace ? 'Not reviewed · no work in the workspace' : 'Not reviewed · reviewers off';
  }
  const AUDIT_KINDS = { wrong: 'Wrong', doubtful: 'Doubtful', incomplete: 'Incomplete' };
  // The most serious first: in the reader's tally and on one passage.
  const KIND_RANK = { wrong: 0, doubtful: 1, incomplete: 2 };
  const kindOf = item => (AUDIT_KINDS[item?.kind] ? item.kind : 'doubtful');
  // review_tool_calls / review_empty (agent_audit.review_failure): a reply
  // with a tool call instead of the review, or an empty one, is not the
  // provider's failure.
  const auditReasons = { review_unreadable: 'its review could not be read', no_time: 'it ran out of time',
    audit_unavailable: 'the review could not be completed', stopped: 'the review was stopped',
    context_limit: 'the work did not fit its context',
    review_tool_calls: 'it called a tool instead of giving its review', review_empty: 'its reply was empty',
    // A crash or the reaper ended the run while it reviewed (agent_runs.finish_run).
    run_interrupted: 'the answer was interrupted' };
  function auditReason(failure) {
    return auditReasons[failure?.code] || failureReason(failure);
  }
  function isAudit(review) {
    return review?.mode === 'audit' && Boolean(review.audit);
  }
  // --- The reviewers' findings and the agent ---------------------------------
  // With Settings › Agent › Pass notes to the agent (agent_review_feedback.py)
  // the review carries `audit.feedback`, and every placed mark the id of its
  // finding (`finding`). After the review the agent takes each solid finding
  // once: it corrects the sentence (state "corrected": the answer's next
  // version, `before` and `after`, `also` [{before, after}] for other places
  // that said the same, no mark any more) or says why it stands
  // ("disputed": the mark stays, with its `reason`). Without the setting
  // there is no `feedback`, and nothing here changes a thing.
  function findingsOf(audit) {
    const found = new Map();
    for (const finding of Array.isArray(audit?.feedback?.findings) ? audit.feedback.findings : []) {
      if (finding && typeof finding.id === 'string') found.set(finding.id, finding);
    }
    return found;
  }
  const corrected = (item, findings) => findings.get(item?.finding)?.state === 'corrected';
  // The findings the agent corrected, each with the reviewers' notes on it:
  // those the finding keeps, else the marks the review still holds of it.
  function correctedFindings(audit) {
    return [...findingsOf(audit).values()].filter(finding => finding.state === 'corrected').map(finding => {
      let notes = (Array.isArray(finding.notes) ? finding.notes : []).filter(note => note && typeof note.note === 'string');
      if (!notes.length) {
        const seen = new Set();
        notes = (audit.claims || []).flatMap(claim => claim?.dissent || []).filter(item => {
          if (item?.finding !== finding.id || seen.has(item.mark ?? item)) return false;
          seen.add(item.mark ?? item);
          return true;
        });
      }
      return { ...finding, notes };
    });
  }
  // While the agent may still correct its answer, nothing of the review
  // stands at the sentences: a mark could go with the sentence it marks.
  // `ended` false: the run (or its review) still goes on. Once it ended
  // without the agent's pass done (a crash), the review shows what it has.
  // An own plan's check (plan-review.js) says itself that it goes on (`going`),
  // wherever its answer is drawn.
  const endedOf = (review, ended) => (review?.going === true ? false : ended);
  function withheld(review, ended) {
    const feedback = review?.audit?.feedback;
    return Boolean(feedback) && feedback.status !== 'done' && endedOf(review, ended) === false;
  }
  // The agent's pass over the findings: those it checks now, those it
  // improved, those whose sentence it kept with a reason (`disputed`),
  // whether it got any, and why a pass did not run or was not kept
  // (`skipped`, agent_review_feedback). Null without findings for the agent.
  function passOf(audit) {
    const feedback = audit?.feedback;
    if (!feedback) return null;
    const findings = [...findingsOf(audit).values()];
    const answered = state => findings.filter(finding => finding.on === 'answer' && finding.state === state).length;
    return { status: feedback.status, skipped: typeof feedback.skipped === 'string' ? feedback.skipped : '',
      checking: findings.filter(finding => finding.state === 'checking'),
      improved: answered('corrected'), disputed: answered('disputed'),
      attempted: findings.some(finding => finding.delivered === 'final') };
  }
  // What a finished pass that took notes changed: the sentences it improved,
  // else, unless the user stopped it or it kept them with a reason, that the
  // answer was not refined: the reader saw it being refined. '' without such
  // a pass. A sentence it kept is a note still open, never a result.
  function passResult(pass) {
    if (pass?.status !== 'done') return '';
    if (pass.improved) return pass.improved === 1 ? '1 sentence improved' : `${pass.improved} sentences improved`;
    return !pass.attempted || pass.skipped === 'stopped' || pass.disputed ? '' : 'Not refined';
  }
  // Whether a sentence of the answer has a reviewer's note.
  const notedSentences = audit => (audit?.claims || []).some(claim => claim?.anchor
    && (claim.dissent || []).some(item => typeof item?.note === 'string' && item.note.trim()));
  // How many notes the agent checks now: a finding is one place (placesOf).
  const checkingNotes = pass => pass.checking.length;
  const checkingWords = count => (count === 1 ? 'The agent is refining the answer with 1 note…'
    : `The agent is refining the answer with ${count} notes…`);
  const REVIEW_FOCUS_MIN = 240; // agent_audit.round_message
  // The agent has the notes and is at work on them.
  const refining = review => isAudit(review) && review.audit.feedback?.status === 'checking';
  function refiningProgress(review) {
    const count = refining(review) && review.versions?.length ? checkingNotes(passOf(review.audit)) : 0;
    if (!count) return '';
    return count === 1 ? App.t('Checking 1 note…') : App.t('Checking {count} notes…', { count });
  }
  // Only final reviews count. An interim finding can still be withdrawn
  // and a reviewer can complete a check without raising any objection.
  function liveProgress(review) {
    if (!isAudit(review) || !review.versions?.length) return '';
    const audit = review.audit;
    if (refiningProgress(review)) return refiningProgress(review);
    if (review.status !== 'running' || (!audit.claims?.length && review.versions[0].text?.trim().length < REVIEW_FOCUS_MIN)) return '';
    const reviewers = audit.reviewers || [];
    const done = reviewers.filter(r => r.status === 'completed').length;
    return done && done < reviewers.length ? App.t('{done} of {total} reviews in', { done, total: reviewers.length }) : '';
  }
  // The notes still open, in the one wording of the page; '' without any.
  const openWords = count => (count === 1 ? '1 note open' : count ? `${count} notes open` : '');
  // What came of a finished pass: its head (passResult, or that the user
  // stopped the correction) and the notes still open, each a phrase of its
  // own for the translation. A pass that never took a note (`skipped`
  // before it began) leaves them open, as they would be without it. Null
  // where no pass ran and nothing is to be said.
  function passSummary(audit) {
    const pass = passOf(audit);
    if (!pass || pass.status !== 'done') return null;
    const open = openWords(noteCounts(audit).open);
    if (pass.skipped === 'stopped' && !pass.improved) return open ? { head: 'Correction stopped', open } : null;
    if (!pass.attempted) return pass.skipped && open ? { head: '', open } : null;
    const head = passResult(pass);
    return head || open ? { head, open } : null;
  }
  const reviewedBy = review => (review.audit.reviewers || []).filter(r => r.status === 'completed');
  // The reviewers who gave their review, by the short names of their
  // families ("Claude", "DeepSeek": the page's model families,
  // window.MODEL_FAMILIES, config.PROVIDERS title), each once. The full
  // model names stand in the details.
  function familyNames(reviewers) {
    const families = Array.isArray(window.MODEL_FAMILIES) ? window.MODEL_FAMILIES : [];
    const names = [];
    for (const reviewer of reviewers) {
      const provider = String(reviewer?.provider || '').toLowerCase();
      const label = String(reviewer?.provider_label || '').toLowerCase();
      const model = String(reviewer?.model?.model || '');
      const family = families.find(f => f?.provider === provider || String(f?.label || '').toLowerCase() === label
        || (f?.apiPrefix && model.startsWith(f.apiPrefix)));
      const name = String(family?.title || reviewer?.provider_label || reviewer?.provider || '').trim();
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }
  // "Claude", "Claude and DeepSeek", "Claude, DeepSeek and ChatGPT", in the
  // reader's language.
  function nameList(names) {
    if (names.length < 2) return names[0] || '';
    return App.t('{first} and {last}', { first: names.slice(0, -1).join(', '), last: names.at(-1) }, 'names');
  }
  // Who checked, in the three forms the head chooses from by its width
  // (agent-chat.css, container agent-head), each a whole phrase, translated
  // here (the names are no words of the dictionary): `full` names the
  // families ("checked by Claude and DeepSeek"), `count` counts them in the
  // composer's words ("checked by 2 AIs"), `brief` and `least` say only
  // that ("checked"). A check in part says so in every form, "checked in
  // part" at the least. Null without a name to give.
  function checkedBy(review) {
    const done = reviewedBy(review);
    const names = familyNames(done);
    if (!names.length) return null;
    const list = nameList(names), count = done.length;
    if (review.status === 'partial') {
      return { full: App.t('checked in part by {names}', { names: list }),
        count: count === 1 ? App.t('checked in part by 1 AI') : App.t('checked in part by {count} AIs', { count }),
        brief: App.t('checked in part'), least: App.t('checked in part'), partial: true };
    }
    return { full: App.t('checked by {names}', { names: list }),
      count: count === 1 ? App.t('checked by 1 AI') : App.t('checked by {count} AIs', { count }),
      brief: App.t('checked'), least: App.t('checked'), partial: false };
  }
  // The head of a turn's activity (agent-activity.js). With notes passed to
  // the agent, while the reviewers are at work, nothing (no parts), since the
  // line under the answer says so and nobody refines yet; once the agent has
  // their notes, that the answer is being refined, `live` (where the page
  // follows it, with how many notes: refiningProgress). Then how the check
  // ended: checked (by every reviewer or in part, named by their families:
  // `by` is the index of that phrase, `forms` its shorter forms for a
  // narrower head), stopped by the user, or not checked (no reviewer
  // finished). What is still open always stands with it (`open`, the index
  // of that phrase), before anything the agent made of the other notes; only
  // here does the page say that there were no objections. `whole`: a check
  // whose notes did not go to the agent is part of the run, and the head's
  // time is the run's. Null without a check.
  function headNote(review, ended) {
    if (!isAudit(review)) return null;
    const audit = review.audit, pass = passOf(audit), over = AUDIT_ENDED.has(review.status);
    const open = openWords(noteCounts(audit).open);
    if (!pass) {
      if (!over || endedOf(review, ended) === false || review.status === 'off' || !review.versions?.length) return null;
    } else {
      const checking = () => (refining(review) ? ['refining…'] : []);
      if (endedOf(review, ended) === false && (!over || pass.status !== 'done')) return { live: true, parts: checking() };
      // A review this view saw no end of (a saved turn still under way).
      if (!over) return { live: false, parts: checking() };
    }
    const note = (state, { result, ...more } = {}) => ({ live: false, ...(pass ? {} : { whole: true }), ...more,
      parts: [state, open || result].filter(Boolean), ...(open ? { open: 1 } : {}) });
    if (review.status === 'cancelled') return note('check stopped');
    if (!AUDIT_DONE.has(review.status) || review.status === 'failed' || !reviewedBy(review).length) return note('not checked');
    const came = { result: pass?.improved ? passResult(pass) : 'no objections' };
    const by = checkedBy(review);
    return by ? note(by.full, { by: 0, forms: by, ...came }) : note(review.status === 'partial' ? 'checked in part' : 'checked', came);
  }
  // The pass ended without checking what it got (agent-activity.js names
  // its step so).
  function correctionUnchecked(review) {
    const pass = passOf(isAudit(review) ? review.audit : null);
    return Boolean(pass && pass.status === 'done' && pass.skipped && pass.skipped !== 'stopped' && !pass.improved);
  }
  // Phrases in one line, " · " between them.
  function phrases(el, parts) {
    for (const [index, text] of parts.filter(Boolean).entries()) {
      if (index) el.append(document.createTextNode(' · '));
      el.append(node('span', '', text));
    }
    return el;
  }
  const stillMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    || App.userSettings?.get?.('stream_animation') === false;
  // The pass over the findings ended: the sentences in the grey go
  // back to ink (agent-chat.css .is-leaving) before this render
  // lays its marks over them, so a mark never cuts in on the grey. One it
  // corrected stays grey until its new words come in (stream-reveal.js
  // rewrite). The newest render waits for that moment; a render that checks
  // again cancels it. False when nothing has to go.
  function leaveChecking(body, review, rewrites, rerender) {
    const pending = body._checkingLeave;
    if (pending?.done) { body._checkingLeave = null; return false; }
    if (pending) { pending.rerender = rerender; return true; }
    const spans = [...body.querySelectorAll('.cx-claim.is-agent-checking:not(.is-still)')];
    if (!spans.length || stillMotion()) return false;
    const findings = findingsOf(review.audit);
    const rewritten = span => rewrites && (span.dataset.findings || '').split(' ').some(id => {
      const finding = findings.get(id);
      return finding?.on === 'answer' && finding.state === 'corrected';
    });
    for (const span of spans) if (!rewritten(span)) span.classList.add('is-leaving');
    const leave = { rerender };
    body._checkingLeave = leave;
    setTimeout(() => {
      if (body._checkingLeave !== leave) return;
      leave.done = true;
      if (body.isConnected) leave.rerender(); else body._checkingLeave = null;
    }, App.motion?.ms?.('state') ?? 200);
    return true;
  }
  // Another render takes over: the grey stays where it still stands.
  function keepChecking(body) {
    if (!body._checkingLeave) return;
    body._checkingLeave = null;
    for (const span of body.querySelectorAll('.cx-claim.is-agent-checking.is-leaving')) span.classList.remove('is-leaving');
  }
  // A view that sees no end of the pass (a tab that does not follow the run)
  // stops the sweep after the server's own deadline for it
  // (agent_review_feedback CORRECTION_SECONDS) and its save, and shows the
  // review as it has it.
  const CHECKING_LIMIT_MS = 180000;
  // One deadline per sweep (`key`: the answer and the findings checked); a
  // render of the same sweep keeps it, any other ends it. At the deadline
  // the newest render's review shows (`_sweepEnd`), with the marks that came
  // in meanwhile under the same key. A sweep past its deadline stays over
  // (`_sweepEnded`, sweepKey): the base view renders the same pending state
  // again and again, and each would start it anew.
  function sweepUntil(body, key, end) {
    body._sweepEnd = end;
    if ((body._sweep || '') === key) return;
    clearTimeout(body._sweepTimer);
    body._sweep = key;
    if (!key) return;
    const raw = body.dataset.markdown;
    body._sweepTimer = setTimeout(() => {
      if (!body.isConnected || body._sweep !== key || body.dataset.markdown !== raw) return;
      body._sweepEnded = key;
      body._sweepEnd?.();
    }, CHECKING_LIMIT_MS);
  }
  const sweepKey = (lineage, pass) => `${lineage}|${pass?.status === 'checking'
    ? pass.checking.map(finding => finding.id).join(',') : ''}`;
  // The text on screen when the review's answer is the agent's correction of
  // it (`corrects`): {from, to} versions, else null.
  function correctionOf(review, raw) {
    if (!isAudit(review) || !review.audit.feedback || typeof raw !== 'string') return null;
    const version = review.versions?.find(v => v.id === review.answer_version);
    if (!version?.corrects || version.text === raw || version.hash !== review.answer_hash) return null;
    const from = review.versions.find(v => v.id < version.id && v.text === raw);
    return from ? { from, to: version } : null;
  }
  function resetCorrections(body) {
    body._corrections?.dispose();
    body._corrections = body._corrected = body._feedbackSeen = body._heldCorrection = null;
    keepChecking(body);
  }
  // The stored copy of a chat gives way to its newest state right after the
  // opening: nobody has read it yet, so no correction waits for a tap.
  function unread(body) {
    if (body) resetCorrections(body);
  }
  function shownText(body, text, owner, review) {
    if (owner && owner !== body._correctionOwner) {
      resetCorrections(body);
      body._correctionOwner = owner;
    }
    const view = body?._corrections;
    if (view) {
      if (text === view.from.text || text === view.to.text || text === view.text) return view.text;
      resetCorrections(body);
    }
    // A final snapshot can carry both versions before the review frame.
    // Let renderAudit own the swap, including a selection or a pending tap.
    if (body?._feedbackSeen?.painted || body?._heldCorrection) {
      const update = correctionOf(review, body.dataset.markdown);
      if (update?.to.text === text) return body.dataset.markdown;
    }
    const corrected = body?._corrected;
    if (!corrected) return text;
    if (corrected.from === text) return corrected.to;
    // The body shows another answer now (the live surface is reused): the
    // correction no longer belongs to it.
    if (corrected.to !== text) body._corrected = null;
    return text;
  }

  function rememberDraft(body, lineage, raw, held, claims) {
    const seen = body._feedbackSeen;
    if (!held) { body._feedbackSeen = null; return; }
    // Corrected claims leave the final audit. Keep their precise quotes
    // only for as long as this draft can still be on screen.
    const same = seen?.lineage === lineage && seen.raw === raw;
    const draft = same ? seen : { lineage, raw, marks: [] };
    if (claims?.length) draft.marks = claims.flatMap(claim => (claim.dissent || [])
      .filter(item => item.finding && item.target)
      .map(item => ({ id: item.finding, quote: plainWords(window.auditTarget?.(claim, item) ?? item.target) })));
    if (same) return;
    body._feedbackSeen = draft;
    // A buffered review and its answer can land in one frame. In that
    // case the first visible version should already contain the fixes.
    requestAnimationFrame(() => {
      if (body._feedbackSeen === draft && body.isConnected && !document.hidden && body.dataset.markdown === raw) {
        draft.painted = true;
      }
    });
  }
  // The places a review's open notes stand on, in the order of the answer,
  // then those whose words it does not hold, then those on the work (`work`).
  // One place is one note for the reader, however many reviewers made it:
  // whoever marks a sentence somebody else marked joins that place, and a
  // mark over several sentences (the same ``mark`` number on each, or their
  // shared finding) joins them. On the work a place is the line of a file,
  // else the log entry. The one count of the page (noteCounts), and that of
  // a shared page (app/services/review_places.py, the same cases in
  // tests/fixtures/review_places.json). The marks of a sentence the agent
  // corrected are no longer the answer's.
  // {work, claims, marks: [{…mark, quote}], quote, kind (the most serious)}
  function placesOf(audit) {
    const findings = findingsOf(audit);
    const places = [];
    const put = (items, own, work, claim) => {
      const open = items.filter(item => item && !corrected(item, findings));
      if (!open.length) return;
      const keys = [...own, ...open.flatMap(item => [item.mark != null ? `mark ${item.mark}` : '',
        item.finding && !own.length ? `finding ${item.finding}` : '']).filter(Boolean)];
      const met = places.filter(place => place.work === work && keys.some(key => place.keys.has(key)));
      const place = met[0] || { work, keys: new Set(), claims: [], marks: new Map() };
      if (!met.length) places.push(place);
      for (const other of met.slice(1)) {
        for (const key of other.keys) place.keys.add(key);
        for (const [key, mark] of other.marks) place.marks.set(key, mark);
        place.claims.push(...other.claims);
        places.splice(places.indexOf(other), 1);
      }
      for (const key of keys) place.keys.add(key);
      if (claim) place.claims.push(claim);
      for (const item of open) {
        const key = item.mark ?? `${item.model}|${item.kind}|${item.note}|${claim ? '' : item.quote || ''}`;
        const words = claim ? (window.auditTarget?.(claim, item) ?? item.target) || claim.anchor : item.quote;
        const known = place.marks.get(key);
        // Over several sentences a mark's quote is its words on each, together.
        if (known && claim) known.quote = `${known.quote} ${words}`;
        else if (!known) place.marks.set(key, claim ? { ...item, quote: words } : item);
      }
    };
    for (const claim of audit?.claims || []) put(claim?.dissent || [], [], false, claim);
    const flat = text => plainWords(text).toLowerCase();
    for (const item of audit?.unplaced || []) if (item) put([item], item.quote ? [`quote ${flat(item.quote)}`] : [], false);
    for (const item of audit?.process || []) {
      if (item) put([item], item.file ? [`file ${item.file}:${item.line || ''}`] : item.entry ? [`entry ${item.entry}`] : [], true);
    }
    return places.map(({ work, claims, marks }) => {
      const all = [...marks.values()], quotes = [...new Set(all.map(mark => mark.quote || ''))];
      // Two reviewers can quote different words of one sentence: then the sentence stands for the place.
      const quote = quotes.find(words => quotes.every(other => flat(words).includes(flat(other))))
        ?? (claims.map(claim => claim.anchor).join(' ') || quotes[0]);
      return { work, claims, marks: all, quote, kind: mostSerious(all) };
    });
  }
  const mostSerious = items => items.map(kindOf).sort((a, b) => KIND_RANK[a] - KIND_RANK[b])[0];
  // The notes can be read: every reviewer ended, or the review was stopped
  // (or never reached its final round) and kept what the reviewers found
  // while the agent worked (``live``).
  function auditReadable(review) {
    if (AUDIT_DONE.has(review.status)) return true;
    // Also while the review runs: the notes of the reviewers that are done.
    return (AUDIT_ENDED.has(review.status) || review.status === 'running') && auditCount(review.audit) > 0;
  }
  // Every place of a review, once: the head, the row under the answer, the
  // activity and the reader say the same number. `total` also counts those on
  // a sentence the agent corrected (the reader lists them with the change),
  // `open` those that still stand, `work` those of them on the agent's work.
  function noteCounts(audit) {
    const places = placesOf(audit), fixed = correctedFindings(audit);
    return { places, open: places.length, work: places.filter(place => place.work).length,
      fixed, corrected: fixed.length, total: places.length + fixed.length };
  }
  const auditCount = audit => noteCounts(audit).total;
  const reviewerLabel = reviewer => reviewer?.provider_label || reviewer?.provider;
  function reviewerName(reviewer, fallback = '') {
    return reviewer?.model?.label || reviewer?.provider_label || reviewer?.provider || fallback;
  }
  // A note on a corrected passage describes the draft. Calling it "Wrong"
  // next to the new sentence would read as a verdict on the replacement.
  const DRAFT_KINDS = { wrong: 'Error in the draft', doubtful: 'Doubt about the draft', incomplete: 'Missing from the draft' };
  function auditNote(item, audit, { draft = false, expanded = false } = {}) {
    const entry = node('li', 'agent-audit-note');
    entry.dataset.kind = kindOf(item);
    const head = node(draft ? 'summary' : 'div', 'agent-audit-note-head');
    const reviewer = (audit?.reviewers || []).find(r => reviewerLabel(r) === item.model);
    const name = reviewerName(reviewer, item.model);
    if (name) {
      const who = node('span', 'agent-audit-by');
      who.append(App.createModelMark?.({ provider: reviewer?.provider_label || item.model, model: reviewer?.model?.model, label: name })
        || node('span', 'model-mark-fallback', String(name).slice(0, 1)));
      const label = node('span', '', String(name));
      label.setAttribute('data-i18n-skip', '');
      who.append(label);
      head.append(who);
    }
    head.append(node('span', 'agent-audit-kind', (draft ? DRAFT_KINDS : AUDIT_KINDS)[kindOf(item)]));
    entry.append(head);
    if (item.entry) {
      const ref = node('span', 'agent-audit-entry');
      const what = item.entry_kind === 'tool' && item.entry_name ? App.agentActivity?.toolName?.(item.entry_name)
        : item.entry_kind === 'step' ? 'Agent step' : null;
      // A file says itself what was worked on.
      const kind = item.file ? '' : what || App.agentWorkLog?.KINDS?.[item.entry_kind] || item.entry_kind;
      if (kind) ref.append(node('span', '', kind));
      ref.append(node('span', 'agent-audit-entry-seq admin-only', `#${item.entry}`));
      if (item.entry_name) {
        const code = node('code', 'admin-only', String(item.entry_name));
        code.setAttribute('data-i18n-skip', '');
        ref.append(code);
      }
      if (item.file) {
        const place = node('code', '', item.line ? App.lineNotes.place({ ...item, path: item.file, first: item.line, last: item.line }) : item.file.split('/').at(-1));
        place.title = item.file;
        place.setAttribute('data-i18n-skip', '');
        ref.append(place);
      }
      entry.append(ref);
    }
    const text = node('p', 'agent-audit-text', String(item.note || ''));
    text.setAttribute('data-i18n-skip', '');
    entry.append(text);
    try {
      const url = new URL(String(item.source || ''));
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
        const link = node('a', 'agent-audit-source text-link', url.hostname.replace(/^www\./, ''));
        link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.setAttribute('data-i18n-skip', '');
        entry.append(link);
      }
    } catch (_) { /* No source. */ }
    // What concerns a file of the user's project (connect/worklog.mjs) can go to the work (connect-git.js).
    if (item.file) {
      const fix = node('button', 'agent-audit-fix text-link', 'Have the AI fix it');
      fix.type = 'button';
      fix.addEventListener('click', () => App.connectGit.give([item]));
      entry.append(fix);
    }
    if (draft) {
      // The body in a box of its own: a details element does not lay out
      // as a grid in every browser.
      const fold = node('details', 'agent-audit-fold'), body = node('div', 'agent-audit-fold-body');
      body.append(...[...entry.childNodes].filter(child => child !== head));
      fold.open = expanded;
      fold.append(head, body);
      entry.append(fold);
    }
    return entry;
  }
  // One passage of the answer: its words once, then every reviewer's note on
  // them, the most serious first, as the mark's card shows them, so the same
  // passage never stands twice, far apart.
  function auditPassage(quote, items, audit, verdict) {
    const passage = node('section', 'agent-audit-passage');
    if (plainWords(quote)) {
      const words = node('q', 'agent-audit-quote', plainWords(quote));
      words.setAttribute('data-i18n-skip', '');
      passage.append(words);
    }
    const list = node('ul', 'agent-audit-notes');
    for (const item of [...items].sort((a, b) => KIND_RANK[kindOf(a)] - KIND_RANK[kindOf(b)])) list.append(auditNote(item, audit));
    // What the agent made of them, in the words of the mark's card
    // (consensus-insights.js): its reason, or that it has not checked them.
    if (verdict?.reply) list.append(agentReply(verdict.reply));
    passage.append(list);
    if (verdict?.unchecked) passage.append(node('p', 'agent-review-note agent-audit-unchecked', verdict.unchecked));
    return passage;
  }
  function agentReply(reason) {
    const entry = node('li', 'agent-audit-note agent-audit-reply');
    const head = node('div', 'agent-audit-note-head');
    head.append(node('span', 'agent-audit-kind', 'The agent disagrees'));
    const text = node('p', 'agent-audit-text', String(reason));
    text.setAttribute('data-i18n-skip', '');
    entry.append(head, text);
    return entry;
  }
  // Markdown a reviewer quoted, or a sentence the agent corrected, as the
  // words a reader sees: a link as its text, no marks of emphasis or code, no
  // list, heading or quote mark at a line's start, and a table row's cells
  // "a · b" instead of its pipes. An escaped pipe is a cell's text, never its
  // border (U+0000 while the row is split). No lookbehind: Safari before
  // 16.4 rejects the whole bundle over one.
  function plainLine(line) {
    const text = line.trim().replace(/\\\|/g, '\u0000')
      .replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,9}[.)]\s+)/, '');
    const row = /^\||\|$|\s\|\s/.test(text);
    const words = !row ? text : text.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
      .filter(cell => cell && !/^:?-{3,}:?$/.test(cell)).join(' · ');
    return { text: words.replace(/\u0000/g, '|'), row };
  }
  function plainWords(text) {
    let words = '';
    let row = false;
    for (const line of String(text || '').split('\n').map(plainLine).filter(line => line.text)) {
      words += !words ? line.text : (row || line.row ? ' · ' : ' ') + line.text;
      row = line.row;
    }
    return words.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|~~|`/g, '')
      .replace(/(^|[\s(·])[*_](\S(?:.*?\S)?)[*_](?=$|[\s).,;:!?·])/g, '$1$2')
      .replace(/\\([*_#>`~\\])/g, '$1')
      .replace(/\s+/g, ' ').trim();
  }
  // Words and marks are a diff's units: "Bio." to "Mrd." changes one word,
  // not the point after it. The blanks before a word go with it and never
  // match on their own: as units of their own, the many blanks of a sentence
  // outweighed its words, and "und Mythos 5.2 am 9.11." came out as confetti.
  // The hour belongs to both sides of a corrected time, even if it is
  // unchanged. Keep a colon in prose ("Cost:") a separate token.
  const DIFF_TOKEN = /(\s*)(\d+(?::\d+)+|[\p{L}\p{N}]+(?:['’.,\-/][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}])/gu;
  // The table of a longer rewrite (a whole table, say) costs more than its
  // diff helps: it shows as before and after.
  const DIFF_MAX_CELLS = 250000;
  // Above this share of changed words a diff is confetti.
  const DIFF_MAX_CHANGED = 0.6;
  // Unchanged words a change keeps around it; longer runs are elided.
  const DIFF_CONTEXT = 6;
  const isSpace = text => !/\S/.test(text);
  // The changes from one text to another as runs: {same} or {gone, came}.
  // Null where a diff would not read better than the two texts.
  function wordDiff(before, after, draft = false) {
    const units = text => [...text.matchAll(DIFF_TOKEN)].map(([, blank, word]) => ({ blank, word }));
    const a = units(before), b = units(after);
    // Only the common start is cut off. Matching from the end too ties a
    // sentence's last point to the end of an added one, and the addition
    // then starts with that point: ". Die übrigen … lesen".
    let start = 0;
    while (start < a.length && start < b.length && a[start].word === b[start].word) start++;
    const n = a.length - start, m = b.length - start;
    if ((n + 1) * (m + 1) > DIFF_MAX_CELLS) return null;
    const same = (i, j) => a[start + i].word === b[start + j].word;
    const lcs = new Uint16Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * (m + 1) + j] = same(i, j) ? lcs[(i + 1) * (m + 1) + j + 1] + 1
          : Math.max(lcs[(i + 1) * (m + 1) + j], lcs[i * (m + 1) + j + 1]);
      }
    }
    // The notes show the new spacing. Inline ranges need exact offsets in
    // the old text, including whitespace next to moved punctuation.
    const kept = draft ? a : b;
    const ops = kept.slice(0, start).map(unit => ['=', unit.blank + unit.word]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && same(i, j)) { const unit = kept[start + (draft ? i : j)]; ops.push(['=', unit.blank + unit.word]); i++; j++; }
      else if (j < m && (i === n || lcs[i * (m + 1) + j + 1] >= lcs[(i + 1) * (m + 1) + j])) {
        const unit = b[start + j++]; ops.push(['+', unit.blank + unit.word]);
      } else { const unit = a[start + i++]; ops.push(['-', unit.blank + unit.word]); }
    }
    const runs = [];
    for (const [op, text] of ops) {
      const last = runs.at(-1);
      if (op === '=') {
        if (last && 'same' in last) last.same += text; else runs.push({ same: text });
        continue;
      }
      const change = last && !('same' in last) ? last : (runs.push({ gone: '', came: '' }), runs.at(-1));
      change[op === '-' ? 'gone' : 'came'] += text;
    }
    const changed = ops.filter(([op]) => op !== '=').length;
    if (!changed || (!draft && changed > DIFF_MAX_CHANGED * (a.length + b.length))) return null;
    return runs;
  }
  // Up to `head` words from the start of an unchanged run and `tail` from its
  // end; null where little would go.
  function elide(text, head, tail) {
    const parts = text.match(/\S+|\s+/g) || [];
    if (parts.filter(part => !isSpace(part)).length <= head + tail + 2) return null;
    // The parts up to the `count`-th word, read from the front.
    const take = (list, count) => {
      const kept = [];
      for (const part of list) {
        if (!count) break;
        kept.push(part);
        if (!isSpace(part)) count--;
      }
      return kept;
    };
    return { start: take(parts, head).join(''), end: take([...parts].reverse(), tail).reverse().join('') };
  }
  // Keep small substitutions together. A long replacement or a rewrite
  // gets separate lines so the two versions never run into each other.
  function changeLine(before, after) {
    const runs = wordDiff(before, after);
    if (!runs || runs.some(run => run.gone && run.came && run.gone.length + run.came.length > 42)) return null;
    const line = node('p', 'agent-audit-quote agent-audit-diff');
    line.setAttribute('data-i18n-skip', '');
    const gap = () => node('span', 'agent-audit-gap', '…');
    for (const [index, run] of runs.entries()) {
      if (!('same' in run)) {
        // Blanks at a change's edges stay unpainted.
        const lead = (run.gone || run.came).match(/^\s*/)[0], trail = (run.gone || run.came).match(/\s*$/)[0];
        const strip = text => text.slice(lead.length && text.startsWith(lead) ? lead.length : 0,
          trail.length && text.endsWith(trail) ? text.length - trail.length : undefined);
        line.append(document.createTextNode(lead));
        const old = strip(run.gone), next = strip(run.came);
        const change = old && next ? node('span', 'agent-audit-swap') : line;
        if (change !== line) line.append(change);
        if (old) change.append(node('del', 'agent-audit-before', old));
        if (old && next) {
          const arrow = node('span', 'agent-audit-arrow', ' → ');
          arrow.setAttribute('role', 'img');
          arrow.setAttribute('aria-label', App.t('Changed to'));
          change.append(arrow);
        }
        if (next) change.append(node('ins', 'agent-audit-after', next));
        line.append(document.createTextNode(trail));
        continue;
      }
      const first = index === 0, last = index === runs.length - 1;
      const cut = elide(run.same, first ? 0 : DIFF_CONTEXT, last ? 0 : DIFF_CONTEXT);
      if (!cut) { line.append(document.createTextNode(run.same)); continue; }
      if (cut.start) line.append(document.createTextNode(`${cut.start} `));
      line.append(gap());
      if (cut.end) line.append(document.createTextNode(` ${cut.end}`));
    }
    return line;
  }
  function correctionTitle(count) {
    return count === 1 ? '1 correction' : App.t('{count} corrections', { count });
  }
  function correctedPassage(finding, audit, expanded) {
    const passage = node('section', 'agent-audit-passage agent-audit-corrected');
    // `also`: other places that said the same and changed with the sentence.
    for (const place of [finding, ...(Array.isArray(finding.also) ? finding.also : [])]) {
      const [before, after] = [plainWords(place?.before), plainWords(place?.after)];
      const line = before && after ? changeLine(before, after) : null;
      if (line) { passage.append(line); continue; }
      const change = node('div', 'agent-audit-change');
      for (const [tag, cls, text] of [['del', 'agent-audit-before', before], ['ins', 'agent-audit-after', after]]) {
        if (!text) continue;
        const words = node(tag, `agent-audit-quote ${cls}`, text);
        words.setAttribute('data-i18n-skip', '');
        const row = node('div', 'agent-audit-version');
        row.append(node('span', 'agent-audit-version-label', tag === 'del' ? 'Before' : 'After'), words);
        change.append(row);
      }
      if (change.childElementCount) passage.append(change);
    }
    const list = node('ul', 'agent-audit-notes');
    for (const item of [...finding.notes].sort((a, b) => KIND_RANK[kindOf(a)] - KIND_RANK[kindOf(b)])) {
      list.append(auditNote(item, audit, { draft: true, expanded }));
    }
    if (list.childElementCount) passage.append(list);
    return passage;
  }
  // "1 wrong · 4 doubtful · 3 incomplete": each part its own phrase for the
  // translation, in the colour of its marks.
  function auditTally(places) {
    const line = node('p', 'agent-audit-tally');
    const words = { wrong: n => `${n} wrong`, doubtful: n => `${n} doubtful`, incomplete: n => `${n} incomplete` };
    for (const kind of Object.keys(KIND_RANK)) {
      const count = places.filter(place => place.kind === kind).length;
      if (!count) continue;
      if (line.childNodes.length) line.append(document.createTextNode(' · '));
      const part = node('span', 'agent-audit-kind', words[kind](count));
      part.dataset.kind = kind;
      line.append(part);
    }
    return line;
  }
  // The reader's first line: how far the review got, when it did not finish.
  // A stopped review says once that its notes came while the agent worked,
  // instead of every reviewer repeating "the review was stopped".
  function auditStatus(review) {
    const reviewers = review.audit.reviewers || [];
    const done = reviewers.filter(r => r.status === 'completed').length;
    if (review.status === 'partial') return window.App.t('{done} of {total} reviewers checked the answer', { done, total: reviewers.length });
    if (review.status === 'cancelled') return auditCount(review.audit) ? 'Stopped. These notes came while the agent was working.' : 'Review stopped';
    if (review.status === 'off') return unreviewed(review, true);
    return { failed: 'Not reviewed because the reviewers did not finish', missing: 'Not reviewed' }[review.status] || '';
  }
  function auditPanel(review) {
    const panel = node('div', 'agent-evidence-panel agent-audit-panel');
    const audit = review.audit;
    const reviewers = audit.reviewers || [];
    const { places, fixed } = noteCounts(audit);
    const groups = places.filter(place => !place.work);
    const work = places.filter(place => place.work).flatMap(place => place.marks);
    const fixedNotes = fixed.flatMap(finding => finding.notes);
    const status = auditStatus(review);
    const pass = !status && passSummary(audit);
    // Corrected notes still belong to the answer's history and total count,
    // but no longer describe an issue in the text the reader sees.
    const onlyCorrections = fixed.length > 0 && !places.length && !status;
    if (status) panel.append(node('p', 'agent-evidence-status', status));
    else if (pass && !onlyCorrections) panel.append(phrases(node('p', 'agent-evidence-status'), [pass.head, pass.open]));
    if (places.length) panel.append(auditTally(places));
    // A note whose words the answer does not hold (`unplaced`) stands among
    // the others, after those of the answer's passages: its quote as words.
    const verdicts = groups.map(group => window.auditFindingVerdict?.(group.marks, audit));
    // One reason for every passage belongs to the group. When even one
    // passage differs, each keeps its own reason next to the words.
    const shared = groups.length > 1 && verdicts[0]?.unchecked &&
      verdicts.every(verdict => verdict?.unchecked === verdicts[0].unchecked);
    if (shared) panel.append(node('p', 'agent-review-note agent-audit-unchecked', verdicts[0].unchecked));
    groups.forEach((group, index) => panel.append(auditPassage(group.quote, group.marks, audit, shared ? null : verdicts[index])));
    if (fixed.length) {
      const section = node('section', 'agent-audit-group');
      const heading = !onlyCorrections ? 'Corrected by the agent' : correctionTitle(fixed.length);
      section.append(node('h5', 'agent-audit-work-head', heading));
      for (const finding of fixed) section.append(correctedPassage(finding, audit, onlyCorrections && fixedNotes.length <= 2));
      panel.append(section);
    }
    if (work.length) {
      const section = node('section', 'agent-audit-group');
      section.append(node('h5', 'agent-audit-work-head', 'On the work'), auditPassage('', work, audit));
      panel.append(section);
    }
    // Who found nothing, and who gave no (final) review: once each, the same
    // reason for several reviewers in one line. A stopped review said it above.
    const noted = new Set([...groups.flatMap(group => group.marks), ...work, ...fixedNotes].map(item => item.model));
    const lines = [];
    const quiet = reviewers.filter(r => r.status === 'completed' && !noted.has(reviewerLabel(r))).map(r => reviewerName(r));
    if (quiet.length) lines.push(`No objections from ${quiet.join(', ')}.`);
    const reasons = new Map();
    // While the review runs, a reviewer without its final round is at work,
    // not missing.
    const running = !AUDIT_ENDED.has(review.status);
    const working = reviewers.filter(r => running && ['waiting', 'running'].includes(r.status));
    if (working.length) lines.push(`Still reviewing: ${working.map(r => reviewerName(r)).join(', ')}.`);
    for (const reviewer of reviewers.filter(r => r.status !== 'completed' && !working.includes(r))) {
      const failure = reviewer.failure || (review.status === 'cancelled' || reviewer.status === 'stopped' ? { code: 'stopped' } : null);
      if (review.status === 'cancelled' && failure?.code === 'stopped') continue;
      const key = `${noted.has(reviewerLabel(reviewer)) ? 'final' : 'none'}|${auditReason(failure)}`;
      reasons.set(key, [...(reasons.get(key) || []), reviewerName(reviewer)]);
    }
    for (const [key, names] of reasons) {
      const [kind, reason] = key.split(/\|(.*)/s);
      lines.push(kind === 'final' ? `No final review from ${names.join(', ')}: ${reason}.` : `No review from ${names.join(', ')}: ${reason}.`);
    }
    if (lines.length) {
      const box = node('div', 'agent-audit-reviewers');
      for (const line of lines) box.append(node('p', 'agent-review-note', line));
      panel.append(box);
    }
    if (AUDIT_DONE.has(review.status) && reviewers.some(r => r.status === 'completed')) {
      const foot = node('div', 'agent-evidence-footer');
      foot.append(node('p', 'agent-review-note', 'Unmarked text means no objection, not confirmed.'));
      panel.append(foot);
    }
    return panel;
  }
  // The reader context of a reviewed answer: its notes ("Notes") and sources.
  // Keyed by its turn too: every answer stopped before it was fixed has the
  // hash of "" (agent_comparison snapshot), and one turn's notes would open
  // another's.
  function auditContext(review, evidence = {}, turnSources = []) {
    const turn = evidence.key ? `${evidence.key}:` : '';
    const context = { key: `agent-audit:${turn}${review.answer_hash}`, question: evidence.question || 'Answer review',
      answers: [], sections: ['differences', 'sources'], labels: { differences: 'Notes' },
      renderPanel: kind => kind === 'sources' ? sourcePanel(turnSources, readUrls(review)) : auditPanel(review) };
    // One review per answer: the reader offers no other basis to switch to.
    context.contextGroup = () => [context];
    contextsByKey.delete(context.key); contextsByKey.set(context.key, context);
    while (contextsByKey.size > 64) contextsByKey.delete(contextsByKey.keys().next().value);
    auditContexts.set(review, context);
    return context;
  }
  // The review in the duration disclosure: who reviewed, what came of it, in
  // the row's count and the glossary's words ("reviewer").
  function renderAuditActivity(host, review, options = {}) {
    const audit = review.audit, reviewers = audit.reviewers || [];
    const comparisons = review.comparisons || [];
    const off = review.status === 'off' || (!AUDIT_ENDED.has(review.status) && unreviewedBySetting(review));
    host.hidden = !reviewers.length && !comparisons.length && !off;
    host._activityReview = review;
    const total = auditCount(audit);
    // Until the agent's pass over the findings is through, as under the
    // answer: the review goes on.
    const hold = withheld(review, options.ended);
    const fixed = correctedFindings(audit).length;
    const pass = passOf(audit), summary = !hold && passSummary(audit);
    const checking = hold && pass?.status === 'checking' ? checkingNotes(pass) : 0;
    // The comparisons by what their cards show: an answer's text only through being there.
    const shown = JSON.stringify(comparisons, (key, value) => UNSHOWN_TEXT.has(key) && typeof value === 'string'
      ? value !== '' : key === 'sources' ? undefined : value);
    const signature = JSON.stringify(['audit', review.status, review.answer_hash, reviewers, total, shown,
      audit.instructed === true, off && audit.setting, ...(audit.feedback ? [hold, fixed, checking, summary] : [])]);
    if (host._activitySignature === signature) return;
    host._activitySignature = signature;
    host.replaceChildren();
    if (comparisons.length) {
      host.append(node('h3', 'visually-hidden', 'Comparison details'));
      adviceCards(host, review);
    }
    if (off) {
      host.append(node('p', 'agent-activity-check', unreviewed(review, true)));
      return;
    }
    if (!reviewers.length) return;
    host.append(node('h3', 'visually-hidden', 'Review details'));
    const card = node('section', 'agent-activity-insight');
    const done = AUDIT_DONE.has(review.status) && !hold, ended = AUDIT_ENDED.has(review.status) && !hold;
    const count = reviewers.length;
    // One line says who reviews and how far it is, not twice over like a
    // form; the outcome stands under it.
    const names = reviewers.map(r => reviewerName(r)).filter(Boolean);
    card.append(node('h4', '', checking ? checkingWords(checking) : !ended ? liveProgress(review) || 'Reviewing the answer…'
      : names.length ? (done ? `Reviewed by ${names.join(', ')}` : `Reviewers: ${names.join(', ')}`)
      : count === 1 ? '1 reviewer' : `${count} reviewers`));
    // A failed review says so once, in the line below.
    const missing = review.status === 'failed' ? [] : reviewers.filter(r => done && r.status !== 'completed').map(r => reviewerName(r));
    if (missing.length) card.append(node('p', '', `No review: ${missing.join(', ')}`));
    // The account's own instructions were in the reviewers' prompt for this
    // message (Settings > Agent, agent_audit.py `instructed`): said where a
    // reader asks why they marked what they marked.
    if (audit.instructed === true) card.append(node('p', 'agent-activity-instructed', 'The reviewers had your instructions.'));
    const found = [total === 1 ? '1 note' : total ? `${total} notes` : '',
      summary?.head || ''].filter(Boolean);
    const outcome = review.status !== 'succeeded' && review.status !== 'partial'
      ? { cancelled: 'Review stopped', failed: 'Not reviewed because the reviewers did not finish' }[review.status] || 'Not reviewed'
      : '';
    // While the reviewers work the line above says so; no second line waits.
    // Without a note the head above says it.
    if (ended && (outcome || found.length)) {
      const check = node('p', 'agent-activity-check', outcome);
      // Each count its own element: one phrase per element for the translation.
      if (!outcome) for (const [index, text] of found.entries()) {
        if (index) check.append(document.createTextNode(' · '));
        check.append(node('span', '', text));
      }
      card.append(check);
    }
    // Stopped with notes from the run: they can be read like a done review's.
    // A failed review without notes has only its reasons, under Notes below
    // the answer: no second way to the same list here.
    const readable = !hold && auditReadable(review) && !(review.status === 'failed' && !total);
    if (readable || !ended) {
      const actions = node('div', 'agent-activity-insight-actions');
      // Glyph and word as in the row under the answer.
      const button = evidenceButton('differences', 'Read the notes', null, 'notes', 'consensus-tab agent-activity-notes');
      button.removeAttribute('aria-controls');
      if (readable) {
        button.addEventListener('click', () => {
          const current = host._activityReview;
          const context = auditContexts.get(current) || auditContext(current);
          App.answerReader?.openContext(context, { section: 'differences', trigger: button });
        });
      } else {
        // Its place is kept while the reviewers work, so the open history
        // does not grow by a row just as the marks arrive.
        actions.classList.add('is-reserved');
        actions.setAttribute('aria-hidden', 'true');
        actions.inert = true;
        button.disabled = true;
      }
      actions.append(button); card.append(actions);
    }
    host.append(card);
  }
  // One mark per reviewer, by its provider, with its state: "working"
  // (waiting or in its final round), "done" or "failed".
  function reviewerMarks(host, reviewers) {
    const seen = new Set();
    reviewers.forEach((reviewer, index) => {
      const key = String(reviewer.provider || reviewer.model?.model || index);
      seen.add(key);
      let mark = [...host.children].find(child => child.dataset.reviewer === key);
      if (!mark) {
        const name = reviewerName(reviewer);
        mark = node('span', 'agent-review-reviewer');
        mark.dataset.reviewer = key;
        mark.style.setProperty('--i', String(index));
        mark.append(App.createModelMark?.({ provider: reviewer.provider_label, model: reviewer.model?.model, label: name })
          || node('span', 'model-mark-fallback', String(name).slice(0, 1)));
        host.append(mark);
      }
      mark.dataset.state = reviewer.status === 'completed' ? 'done'
        : ['failed', 'stopped', 'cancelled'].includes(reviewer.status) ? 'failed' : 'working';
    });
    for (const child of [...host.children]) if (!seen.has(child.dataset.reviewer)) child.remove();
  }
  // The status at the end of the row under the answer: only what the row
  // cannot say itself. While the reviewers work it stands where Watch and
  // Share will; a partial review is a quiet word, no line of its own; a
  // failed one says what it means. Stopped before the answer was written,
  // the notice above says it.
  function rowStatus(review, { pending, empty, status = review.status }) {
    if (pending) return liveProgress(review) || 'Reviewing the answer…';
    const reviewers = review.audit.reviewers || [];
    const done = reviewers.filter(r => r.status === 'completed').length;
    if (status === 'partial') return window.App.t('{done} of {total} reviewed', { done, total: reviewers.length });
    if (status === 'cancelled') return empty ? '' : 'Review stopped';
    if (status === 'off') return unreviewed(review, false);
    return { failed: 'Not reviewed because the reviewers did not finish', missing: 'Not reviewed' }[status] || '';
  }
  // A finished review is announced, never shown: the marks and the row say
  // it to the eye.
  function rowAnnouncement(review) {
    const count = auditCount(review.audit);
    return !count ? (review.status === 'partial' || !reviewedBy(review).length ? '' : 'Review finished: no objections') : count === 1 ? 'Review finished: 1 note' : `Review finished: ${count} notes`;
  }
  // A phone draws the marks as one overlapping stack that takes no taps of
  // its own (agent-chat.css); the stack's tap is its first mark's.
  function stackTaps(stack) {
    stack.addEventListener('click', event => {
      const first = stack.querySelector('.agent-inline-model:not(:disabled)');
      if (event.target === stack && first && getComputedStyle(first).pointerEvents === 'none') first.click();
    });
  }
  // The reviewers beside "Thought for …" of a turn in the history, as the
  // live turn shows them (agent-delegation.js); each opens the notes.
  // While the review runs they wait, as its Notes do.
  function historyReviewers(body, review, open, pending) {
    body._agentModels?.remove(); body._agentModels = null;
    const activity = body.parentElement?.querySelector(':scope > * > .agent-activity > summary');
    const reviewers = review.audit?.reviewers || [];
    if (!activity || !reviewers.length) return;
    const models = node('span', 'agent-inline-models agent-history-models');
    const stack = node('span', 'agent-model-stack'); models.append(stack); stackTaps(stack);
    for (const reviewer of reviewers) {
      const name = reviewerName(reviewer);
      const button = node('button', 'agent-inline-model'); button.type = 'button';
      button.title = name; button.setAttribute('aria-label', `Notes from ${name}`);
      button.append(App.createModelMark?.({ provider: reviewer.provider_label, model: reviewer.model?.model, label: name })
        || node('span', 'model-mark-fallback', String(name).slice(0, 1)));
      if (pending) button.disabled = true;
      else button.addEventListener('click', () => open('differences', { trigger: button }));
      stack.append(button);
    }
    // A click on a mark opens the notes, not the activity.
    models.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
    activity.append(models);
    body._agentModels = models;
  }
  // A selection the reader holds in the answer.
  function selectedIn(body) {
    const selection = window.getSelection?.();
    return Boolean(selection?.rangeCount) && !selection.isCollapsed
      && (body.contains(selection.anchorNode) || body.contains(selection.focusNode));
  }
  // The agent's correction waits while the reader holds a selection in the
  // answer: rewritten under it, the selection would end on other words. It
  // lands once the selection is gone, with the newest review by then.
  function holdForSelection(body, review, evidence) {
    body._heldCorrection = { review, evidence };
    if (body._selectionWatch) return;
    const watch = () => {
      if (body.isConnected && body._heldCorrection && selectedIn(body)) return;
      document.removeEventListener('selectionchange', watch);
      body._selectionWatch = null;
      const held = body._heldCorrection;
      body._heldCorrection = null;
      if (held && body.isConnected) render(body, held.review, held.evidence);
    };
    body._selectionWatch = watch;
    document.addEventListener('selectionchange', watch);
  }
  // Only final marks placed on the exact answer. A single doubt or a
  // mark on the work log is never a reason to interrupt the reader.
  function reviewFocus(audit, raw, checking) {
    const complete = new Set((audit.reviewers || []).filter(r => r.status === 'completed').map(r => r.provider_label));
    const checkingIds = new Set(checking.map(f => f.id));
    let quote = '';
    for (const claim of audit.claims || []) {
      const marks = (claim.dissent || []).filter(m => !m.live && m.model && complete.has(m.model)
        && (!checkingIds.size || checkingIds.has(m.finding)));
      if (new Set(marks.map(m => m.model)).size < 2 && !marks.some(m => m.kind === 'wrong' && m.source)) continue;
      for (const mark of marks) {
        const target = mark.target?.trim();
        if (!target || !raw.includes(target)) continue;
        if (mark.check_question) return App.t('Under review · {question}', { question: mark.check_question });
        if (!quote && target.length >= 12 && target.length <= 95 && !/[<>@/`{}[\]\n]/.test(target)) quote = target;
      }
    }
    return quote ? App.t('The review concerns the passage “{quote}”.', { quote }) : '';
  }

  // The clock starts when the answer has actually settled on screen.
  // Change only the existing footer. Never move a paragraph the user
  // might already be reading, or replay a status in a saved chat.
  function followReview(body, host, status, id, focus, raw) {
    const now = performance.now();
    const state = host._focus;
    clearTimeout(state?.timer);
    if (!id) { host._focus = null; return; }
    const current = state?.id === id && state.raw === raw ? state : { id, raw, started: now };
    host._focus = current;
    if (!focus || (current.shown && current.shown !== focus)) { current.focus = null; return; }
    if (current.focus !== focus) {
      current.focus = focus;
      current.since = now;
    }
    const show = () => {
      if (!status.isConnected || host._focus !== current || host.hidden || document.hidden
        || body.dataset.markdown !== raw) return;
      current.shown = focus;
      status.classList.remove('visually-hidden');
      status.classList.add('is-review-focus');
      if (status.textContent !== focus) status.textContent = focus;
    };
    const delay = Math.max(current.started + 6000, current.since + 1500) - now;
    if (delay <= 0) {
      show();
      return current.shown === focus;
    }
    current.timer = setTimeout(show, delay);
  }

  function describeEdit({ id, before, after, kind }, marks) {
    const anchor = plainWords(before);
    const reason = Object.prototype.hasOwnProperty.call(AUDIT_KINDS, kind) ? App.t(AUDIT_KINDS[kind]) : '';
    const next = plainWords(after);
    if (anchor === next && window.marked?.parse && window.DOMPurify) {
      const links = linksOf(before), updated = linksOf(after);
      if (links.length === updated.length) {
        const changed = links.filter((link, i) => link.url !== updated[i].url && link.title === updated[i].title);
        if (changed.length === 1) return { anchor, reason, source: changed[0] };
      }
    }
    const quotes = marks.filter(mark => mark.id === id).map(mark => mark.quote);
    const ranges = App.agentCorrections.ranges(anchor, wordDiff(anchor, next, true), quotes);
    return { anchor, reason, ranges };
  }

  function replacementWords(before, after) {
    // The first argument supplies the exact offsets, here in the new text.
    const runs = wordDiff(after, before, true);
    return runs && App.agentCorrections.ranges(after, runs, [], true);
  }

  function renderAudit(body, review, evidence, host, raw, turnSources) {
    const lineage = review.versions?.[0]?.hash || '';
    let view = body._corrections;
    if (view && (view.to.hash !== review.answer_hash || view.from.hash !== lineage)) {
      resetCorrections(body);
      view = null;
    }
    const correction = view ? null : correctionOf(review, raw);
    const deferred = Boolean(correction) && selectedIn(body);
    const seen = body._feedbackSeen;
    const displayed = Boolean(correction && seen?.painted && seen.lineage === lineage && seen.raw === raw);
    if (displayed && !deferred && App.userSettings?.get?.('auto_apply_corrections') !== true) {
      view = App.agentCorrections?.create(body, correction, correctedFindings(review.audit), selectedIn,
        current => render(body, current.review, current.evidence), seen.marks);
      body._corrections = view;
    }
    if (view) {
      view.review = review;
      view.evidence = evidence;
    }
    const onScreen = view ? view.text : correction && !deferred ? correction.to.text : raw;
    const version = deferred ? correction.from : review.versions?.find(v => v.id === review.answer_version);
    const exact = Boolean(version) && onScreen === version.text && (deferred || version.hash === review.answer_hash);
    // While the agent may still correct the answer, the review shows nothing
    // at the sentences and the row goes on reviewing; a sweep past its
    // deadline counts as ended (sweepUntil).
    const pass = passOf(review.audit);
    const sweep = sweepKey(lineage, pass);
    const hold = deferred || (body._sweepEnded !== sweep && withheld(review, evidence.ended));
    // The agent checks findings now: the line under the row says how many
    // (only while this view follows the run).
    const checking = !deferred && hold && exact && pass?.status === 'checking' ? pass.checking : [];
    // From a reviewer's first note until the agent's pass is through, the
    // sentences with notes stand in the grey with the band: the first
    // reviewer is done seconds before the last, and the reader sees where a
    // note lies instead of an answer that looks finished. No mark yet: the
    // sentence may still change.
    const noted = !deferred && hold && exact && notedSentences(review.audit);
    // Before anything changes on screen: the answer still shows what it
    // showed, and the render that follows reads it the same way.
    if (!noted && !view && (!correction || displayed) && leaveChecking(body, review,
      displayed && !deferred && App.streamReveal?.active?.(),
      () => render(body, review, evidence))) return;
    keepChecking(body);
    const relight = raw !== onScreen && (view || displayed);
    if (deferred) holdForSelection(body, review, evidence);
    else if (raw !== onScreen) {
      raw = onScreen;
      body.dataset.markdown = raw;
      if (!view) body._corrected = { from: correction.from.text, to: raw };
    }
    rememberDraft(body, lineage, raw, exact && hold, review.audit?.claims);
    view?.show(openWords(noteCounts(review.audit).open));
    const done = AUDIT_DONE.has(review.status) && !hold;
    // Stopped or not reviewed, with notes from the run (auditReadable): the
    // row offers them, also under an answer that was never fixed.
    const notesOnly = !done && !hold && auditReadable(review);
    // Stopped before an answer was fixed, without notes, after the models
    // the agent asked had answered: the row offers their answers.
    const adviceOnly = !review.versions?.length && !notesOnly && advised(review);
    const state = AUDIT_ENDED.has(review.status) || !unreviewedBySetting(review) ? review.status : 'off';
    // The reviewers still work on the fixed answer: the row stands already
    // as it will, Notes waiting in grey.
    const pending = exact && (!AUDIT_ENDED.has(state) || hold);
    // Some of them are done and found something: their marks and notes show
    // now, the row keeps saying that the review goes on.
    const early = pending && !hold && auditCount(review.audit) > 0;
    const empty = typeof raw !== 'string' || !raw.trim();
    if (!host?.isConnected) {
      host = node('section', 'agent-review'); placeRow(body, host, raw); body._agentReview = host;
      host.setAttribute('aria-label', 'Answer evidence');
    } else if (empty) placeRow(body, host, raw);
    const still = stillMotion();
    // Also a pass over findings with no noted sentence on screen: the row
    // (Notes waiting, "The agent is refining…") waits for its end as well.
    sweepUntil(body, noted || checking.length ? sweep : '', () => render(body, review, { ...evidence, ended: true }));
    // The reviewers can finish a frame before the correction starts.
    // Keep one clock across both while the same answer is pending.
    const follow = pending && !empty && !deferred && endedOf(review, evidence.ended) === false && raw.trim().length >= REVIEW_FOCUS_MIN
      ? evidence.liveId : null;
    const signature = JSON.stringify(['audit', review, raw, exact, turnSources, body._agentRenderSerial || 0, follow,
      ...(review.audit.feedback ? [hold, still] : [])]);
    if (host.dataset.signature === signature) {
      // An equal review object (the run's end): the activity's buttons find
      // the same contexts, with the turn's sources.
      if (host._advice) activityContexts.set(review, host._advice);
      if (host._auditContext) auditContexts.set(review, host._auditContext);
      window.linkifyAgentSources?.(body, turnSources); return;
    }
    host.dataset.signature = signature; host._hasReview = true;
    host.hidden = !(view || exact || notesOnly || adviceOnly);
    host.classList.add('is-audit');
    host.classList.remove('has-agreement');
    // The check line of agent-chat.js gives its place to the row.
    if (pending) { body._checkStatus?.remove(); body._checkStatus = null; }
    // One live region for the review, kept across renders: the change from
    // "Reviewing the answer…" to its result is announced.
    const status = host._auditStatus || node('span', 'agent-review-status');
    host._auditStatus = status;
    status.setAttribute('role', 'status'); status.dataset.state = pending ? 'running' : state;
    const shown = checking.length ? '' : exact || notesOnly ? rowStatus(review, { pending, empty, status: state }) : '';
    const said = shown || (checking.length ? checkingWords(checkingNotes(pass)) : exact && done ? rowAnnouncement(review) : '');
    if (!followReview(body, host, status, follow, follow && reviewFocus(review.audit, raw, checking), raw)) {
      if (status.textContent !== App.t(said)) status.textContent = said;
      status.classList.toggle('visually-hidden', !shown);
      status.hidden = !said;
      status.classList.remove('is-review-focus');
    }
    // While they work, the reviewers' marks stand before the word, each
    // breathing until its final round is in (agent-chat.css); the answer
    // above stays still. Kept across renders, so a mark never restarts.
    const marks = host._auditReviewers || node('span', 'agent-review-reviewers');
    host._auditReviewers = marks;
    marks.setAttribute('aria-hidden', 'true');
    // The reviewers are through while the agent checks their findings.
    marks.hidden = !pending || checking.length > 0;
    if (pending) reviewerMarks(marks, review.audit?.reviewers || []);
    // The answer's actions (Copy, Watch, Share) stay: their modules place
    // them only with the turn's projection, and a render of its own (the
    // grey leaving after the agent's pass, a held correction) came after
    // that and left the row without them.
    for (const child of [...host.children]) {
      if (child !== status && child !== marks && !child.matches('.consensus-share-pill')) child.remove();
    }
    const tabs = evidenceNav();
    host.prepend(tabs);
    if (status.parentNode !== host) host.append(status);
    if (marks.parentNode !== host || marks.nextSibling !== status) host.insertBefore(marks, status);
    const context = auditContext(review, evidence, turnSources);
    host._auditContext = context;
    const open = (section, options = {}) => App.answerReader?.openContext(context, { section, ...options });
    // The marks of exactly this answer: of every reviewer once the review is
    // done, before that of those whose final round is in. A review that then
    // stops keeps them (notesOnly): a mark that showed never goes away.
    // A render while the grey stands (another reviewer through, the pass
    // begun) builds the sentences anew: those in it already neither step
    // into it again nor start their band over.
    const standing = new Set([...body.querySelectorAll('.cx-claim.is-agent-checking')]
      .map(span => span.dataset.claim).filter(Boolean));
    const place = () => overText(body, raw, () => {
      if (exact && !hold && (done || early || notesOnly)) window.renderStoredAuditMarks?.(body, review.audit, {
        openNotes: (trigger = document.activeElement) => open('differences', { trigger }),
        places: placesOf(review.audit) });
      const markSources = view && !exact ? view.mark(still, describeEdit) : null;
      if (noted) {
        const beat = App.motion?.ms?.('beat') ?? 1800;
        body.style.setProperty('--checking-phase', `-${Math.round((App.textBands?.now() ?? performance.now()) % beat)}ms`);
        window.renderAuditChecking?.(body, review.audit, { still, standing });
      }
      window.linkifyAgentSources?.(body, turnSources);
      markSources?.();
      if (noted || markSources) {
        // CSS already runs the sweep on performance.now(). Its observer
        // takes over that same clock without restarting the letters.
        if (App.later?.ready('text-bands') !== false) App.textBands?.watch(body);
        else if (body.querySelector('.cx-claim.is-agent-checking, .agent-correction')) {
          App.later.load('text-bands', { quiet: true }).then(ready => {
            if (ready && body.isConnected) App.textBands.watch(body);
          });
        }
      }
    });
    if (relight && App.streamReveal?.rewrite) App.streamReveal.rewrite(body, place, replacementWords);
    else place();
    body._markSignature = null;
    const { total: count, work, fixed, corrected } = noteCounts(review.audit);
    // A correction belongs to an earlier draft. Use the reader's actual
    // before/after and attribution, never another mark on the final answer.
    // Build the diff only when Notes opens and only for this exact version.
    const corrections = App.native && done && (exact || view) && corrected ? {
      label: correctionTitle(fixed.length),
      only: corrected === count,
      passages: () => fixed.map(finding => correctedPassage(finding, review.audit,
        fixed.flatMap(one => one.notes).length <= 2)),
    } : null;
    body._cxNotes = { total: count, work, corrected, corrections };
    // The answers the agent asked for (compare_models), read in their own
    // reader context; the first comparison with an answer opens, the others
    // in its picker.
    const advice = adviceContexts(review, turnSources);
    host._advice = advice;
    const answered = (review.comparisons || []).reduce((n, c) => n + (c.answers || []).length, 0);
    const firstAnswered = advice.find(c => c.answers.some(a => a.status === 'complete')) || advice[0];
    // Notes waiting, then with their number. Without any the head says that
    // there were no objections; only where a reviewer gave no review Notes
    // stays, without a number: it says why.
    const cells = [];
    if (pending && !early) cells.push(['differences', 'Notes', null, 'notes']);
    else if ((done && (count || review.status === 'partial' || !reviewedBy(review).length)) || notesOnly) cells.push(['differences', 'Notes', count || null, 'notes']);
    if (advice.length && answered) cells.push(['answers', 'Answers', answered, 'answers']);
    if (turnSources.length) cells.push(['sources', 'Sources', turnSources.length, 'sources']);
    for (const [section, label, number, glyph] of cells) {
      const button = section === 'sources' ? sourceAction(turnSources, host) : evidenceButton(section, label, number, glyph);
      if (pending && !early && section === 'differences') {
        button.disabled = true; button.classList.add('is-pending');
      } else if (section === 'answers') {
        button.addEventListener('click', () => App.answerReader?.openContext(firstAnswered, { section, trigger: actionOpener(button) }));
      } else if (section === 'differences') {
        button.addEventListener('click', () => {
          const trigger = actionOpener(button);
          if (notesSheet(body, count)) App.claimPopover.list(body, { trigger, details: () => open(section, { trigger }) });
          else open(section, { trigger });
        });
      } else if (section === 'sources') {
        button.addEventListener('click', () => {
          const trigger = actionOpener(button);
          sourcesSheet(turnSources, trigger) || open(section, { trigger });
        });
      } else button.addEventListener('click', () => open(section, { trigger: actionOpener(button) }));
      tabs.append(button);
    }
    for (const context of advice) App.answerReader?.refreshContext(context);
    if (body.classList.contains('thread-history-answer-body')) historyReviewers(body, review, open, pending && !early);
    else { body._agentModels?.remove(); body._agentModels = null; }
    App.answerReader?.refreshContext(context);
    if (evidence.reveal || body._revealedMarks === review.answer_hash) revealMarks(body, review.answer_hash);
  }
  // On a phone Notes is a sheet over the answer that lists its marked
  // passages (consensus-insights.js openMarkList), as long as the answer
  // shows them; notes only on the work, or marks hidden by the highlight
  // setting, keep the reader.
  function notesSheet(body, count) {
    if (!App.popover?.phone?.() || !App.claimPopover?.list) return false;
    if (!count || body._cxNotes?.corrections?.only) return true;
    return !document.body.classList.contains('consensus-markers-hidden')
      && !!body.querySelector('.cx-claim.is-audit.is-interactive:not(.is-marker-filtered)');
  }
  // On a phone Sources is a sheet of the answer's sources (sources.js),
  // each a row that opens its page.
  function sourcesSheet(sources, trigger) {
    return !!App.popover?.phone?.() && !!App.sourceSheet?.openList?.(sources, { trigger });
  }
  // Every render of an answer ends with its links that lead nowhere marked
  // (sources.js markMissingAnswerLinks), whichever way it took.
  function render(body, review, evidence = {}) {
    if (!body?.parentElement) return;
    renderReview(body, review, evidence);
    window.markMissingAnswerLinks?.(body, review);
  }
  function renderReview(body, review, evidence) {
    // A correction held for a selection is this render's to decide (renderAudit).
    body._heldCorrection = null;
    if (!isAudit(review)) { sweepUntil(body, '', null); resetCorrections(body); }
    const version = review?.versions?.find(v => v.id === review.answer_version);
    const raw = body.dataset.markdown ?? version?.text;
    const turnSources = sourcesOf(body, review, evidence, raw);
    let host = body._agentReview;
    // Also a review stopped before any answer was fixed, when it kept notes
    // from the run or the models the agent asked had answered (compare_models):
    // an audit turn never shows the comparison mode's check row.
    if (isAudit(review) && (review.versions?.length || auditReadable(review) || advised(review))) {
      renderAudit(body, review, evidence, host, raw, turnSources);
      return;
    }
    if (host?._focus) { clearTimeout(host._focus.timer); host._focus = null; }
    // Otherwise only the sources, also for an audit turn stopped while
    // compare_models had no answer yet.
    if (!review?.comparisons?.length || isAudit(review)) {
      const unmark = host?._hasReview && typeof body.dataset.markdown === "string";
      overText(body, unmark ? body.dataset.markdown : null, () => window.linkifyAgentSources?.(body, turnSources));
      body._agentModels?.remove(); body._agentModels = null;
      if (!turnSources.length) {
        host?.remove(); body._agentReview = null; return;
      }
      if (!host?.isConnected) {
        host = node('section', 'agent-review'); placeRow(body, host, raw); body._agentReview = host;
        host.setAttribute('aria-label', 'Answer evidence');
      }
      // An answer without a comparison may still rest on pages the agent read.
      const read = readUrls(review);
      const signature = JSON.stringify([evidence.key, evidence.question, turnSources, [...read]]);
      if (host.dataset.signature === signature) return;
      host.dataset.signature = signature; host._hasReview = false; host.hidden = false;
      const context = { key: `agent-sources:${evidence.key || body.id || evidence.question}`, question: evidence.question || 'Answer sources',
        answers: [], sections: ['sources'], renderPanel: () => sourcePanel(turnSources, read) };
      const nav = evidenceNav();
      const button = sourceAction(turnSources, host);
      button.addEventListener('click', () => {
        const trigger = actionOpener(button);
        sourcesSheet(turnSources, trigger) || App.answerReader?.openContext(context, {section: 'sources', trigger});
      });
      nav.append(button);
      // The answer's actions stay behind the links (renderAudit).
      host.classList.remove('has-agreement');
      host.replaceChildren(nav, ...[...host.children].filter(child => child.matches('.consensus-share-pill')));
      App.answerReader?.refreshContext(context); return;
    }
    if (!host?.isConnected) {
      host = node("section", "agent-review"); placeRow(body, host, raw); body._agentReview = host;
      host.setAttribute("aria-label", "Answer evidence");
    }
    const exact = !!version && raw === version.text && version.hash === review.answer_hash;
    const boundCheck = comparison => currentCheck(review, comparison, raw);
    const signature = JSON.stringify([review, raw, exact, turnSources, body._agentRenderSerial || 0]);
    if (host.dataset.signature === signature) {
      activityContexts.set(review, host._contexts);
      window.linkifyAgentSources?.(body, turnSources); return;
    }
    host.dataset.signature = signature;
    host._hasReview = true;
    host.classList.remove('has-agreement');
    host.replaceChildren();
    const issues = review.comparisons.flatMap(c => checkIssues(c, boundCheck(c)));
    const state = ['succeeded', 'partial'].includes(review.status) && !review.comparisons.every(boundCheck) ? 'required'
      : review.status === 'succeeded' && issues.length ? 'partial' : review.status;
    host.hidden = !version && ["required", "running"].includes(state);
    const summary = node("div", "agent-review-summary");
    const status = node("span", "agent-review-status", summaryText(state, issues));
    status.setAttribute("role", "status"); status.dataset.state = state;
    status.hidden = !status.textContent;
    status.title = [...issues.map(issueText), "Model agreement compares perspectives; it is not independent fact checking."].join('. ');
    summary.append(status); host.append(summary);
    const tabs = evidenceNav(); host.append(tabs);
    const fallback = node("div", "consensus-claims-fallback"); fallback.hidden = true; host.append(fallback);
    let contexts;
    contexts = review.comparisons.map(comparison => {
      const check = boundCheck(comparison);
      const answers = comparison.answers || [];
      const sources = turnSources;
      const findAnswer = name => answers.find(a => [a.provider, a.provider_label, a.model?.label].some(v => v?.toLowerCase() === name?.toLowerCase()));
      // With the answer check off the reader has no review tab.
      const off = check?.status === 'off';
      const context = { key: `agent-evidence:${comparison.id}`, question: comparison.question, scopeLabel: "Comparison focus",
        check, modelCount: answers.length, ...(off ? { sections: ['answers', 'sources'] } : {}),
        contextLabel: comparison.question.length > 64 ? comparison.question.slice(0, 61) + "…" : comparison.question,
        contextGroup: () => contexts,
        answers: readerAnswers(comparison) };
      const open = (section, options = {}) => App.answerReader?.openContext(context, { section, ...options });
      const navigation = {
        canOpen: name => !!findAnswer(name),
        open: (name, quote, trigger) => open("answers", { model: findAnswer(name)?.provider_label || findAnswer(name)?.provider, quote, trigger })
      };
      context.renderPanel = kind => {
        const panel = node("div", "agent-evidence-panel");
        if (kind === "sources") {
          return sourcePanel(sources, readUrls(review));
        }
        const localIssues = checkIssues(comparison, check);
        const status = evidenceStatus(comparison, answers, check, state, localIssues);
        if (status) panel.append(status);
        for (const issue of localIssues.filter(i => decisive.has(i.code))) {
          // These change how the panel reads (no marks at all), so they stay visible.
          panel.append(node('p', 'agent-review-note agent-evidence-limit', issueText(issue) + '.'));
        }
        // Everything after the cards is supporting detail: one quiet footer
        // below a hairline instead of notes and reports above the findings.
        const footer = node("div", "agent-evidence-footer");
        if (check?.skipped === PASSAGE_CHECKED) {
          panel.append(node("p", "agent-review-note", PASSAGE_NOTE));
        } else if (off) {
          panel.append(node("p", "agent-review-note", OFF_NOTE));
        } else if (!check || !check.differences_data) {
          panel.append(node("p", "agent-review-note", exact ? "This answer has no finished answer check yet."
            : "The text changed. This version needs a new answer check."));
        } else {
          const cards = node("div", "agent-evidence-differences");
          window.renderStoredDifferenceCards?.(cards, check.differences_data, {
            modelLabel: name => findAnswer(name)?.model?.label || name, answerNavigation: navigation
          });
          panel.append(cards);
        }
        if ((review.versions || []).length > 1) {
          const history = node("details", "agent-evidence-context"); history.append(node("summary", "", "Earlier answer version"));
          for (const prior of review.versions.slice(0, -1)) {
            history.append(node("p", "agent-review-note", `Version ${prior.id} · ${App.t(states[prior.status] || "Not reviewed")}`));
            const text = node("div", "consensus-answer-body"); window.injectMarkdown?.(text, prior.text, []); history.append(text);
            window.linkifyAgentSources?.(text, safeSources([{sources}, {text: prior.text}]));
          }
          footer.append(history);
        }
        panel.append(footer);
        return panel;
      };
      context.mark = () => {
        // Same text, check, sources and DOM: keep the marked DOM. Rebuilding
        // it on every live update restarted the reveal and hover state.
        const markSignature = JSON.stringify([raw, context.key, check?.differences_data || null, sources,
          body._agentRenderSerial || 0]);
        // Without claims to mark, the first node tells whether the body was
        // redrawn since; a morphed render keeps it but counts as a write.
        const intact = body._markedWrites === body._markdownWrites && (check?.differences_data?.claims?.length
          ? Boolean(body.querySelector('.cx-claim')) : !!body.firstChild && body._markedFirst === body.firstChild);
        if (body._markSignature === markSignature && intact) {
          // The evidence row was rebuilt: its key-claims list moves along.
          const previous = body._markFallback;
          if (previous && previous !== fallback) { fallback.replaceChildren(...previous.childNodes); fallback.hidden = previous.hidden; }
          body._markFallback = fallback;
          return;
        }
        body._markSignature = markSignature;
        body._markFallback = fallback;
        fallback.replaceChildren(); fallback.hidden = true;
        // A body that already shows exactly this text, unmarked (a saved turn
        // just rendered), is marked as it is: rendering it a second time would
        // cost every opened chat a second Markdown pass per turn.
        overText(body, raw, () => {
          if (check?.differences_data) window.renderStoredConsensusClaims?.(body, check.differences_data, fallback, sources, {
            answerNavigation: navigation,
            focusDifference: differenceIndex => open("differences", { index: differenceIndex, trigger: document.activeElement })
          });
          window.linkifyAgentSources?.(body, sources);
        });
        body._markedWrites = body._markdownWrites;
        body._markedFirst = body.firstChild;
      };
      context.links = () => {
        const differences = check?.differences_data?.differences || [];
        const contradictions = differences.filter(d => d.type === "contradiction").length;
        // "Sources 0" would lead to an empty list.
        return [...(off ? [] : [["differences", contradictions ? "Contradictions" : differences.length ? "Differences" : "Review", contradictions || differences.length || null]]),
          ["answers", "Answers", answers.length], ...(sources.length ? [["sources", "Sources", sources.length]] : [])];
      };
      return context;
    });
    host._contexts = contexts;
    // Keys are comparison ids, so earlier turns stay findable (the agent
    // panel opens a model's answer from any turn); the oldest drop out.
    for (const context of contexts) { contextsByKey.delete(context.key); contextsByKey.set(context.key, context); }
    while (contextsByKey.size > 64) contextsByKey.delete(contextsByKey.keys().next().value);
    activityContexts.set(review, contexts);
    // Turns saved with a skipped answer check open on a comparison with marks.
    let chosen = contexts.find(c => c.key === host._selectedBasis)
      || contexts.find(c => c.check?.skipped !== PASSAGE_CHECKED) || contexts[0];
    function select(context) {
      chosen = context; host._selectedBasis = context.key;
      context.mark(); tabs.replaceChildren();
      // The score belongs to the comparison the row shows.
      host.querySelector(':scope > .agent-agreement')?.remove();
      const agreement = agreementNode(context.check, context.modelCount);
      host.classList.toggle('has-agreement', Boolean(agreement));
      if (agreement) host.append(agreement);
      for (const [section, label, count] of context.links()) {
        const button = section === 'sources' ? sourceAction(turnSources, host) : evidenceButton(section, label, count);
        button.addEventListener("click", () => {
          const trigger = actionOpener(button);
          if (section === 'sources' && App.nativeChat && sourcesSheet(turnSources, trigger)) return;
          App.answerReader?.openContext(context, { section, trigger });
        });
        tabs.append(button);
      }
    }
    if (contexts.length > 1) {
      const label = node("label", "agent-evidence-focus"); label.append(node("span", "", "Evidence for"));
      const picker = node("select"); picker.setAttribute("aria-label", "Comparison basis");
      for (const context of contexts) picker.append(new Option(context.contextLabel, context.key));
      picker.value = chosen.key; picker.addEventListener("change", () => select(contexts.find(c => c.key === picker.value)));
      label.append(picker); summary.append(label);
    }
    select(chosen);
    // A later render of the same answer (e.g. the end of the run) may rebuild the marks while they still stroke on; it carries
    // the stroke on instead of dropping every mark in at once.
    if (evidence.reveal || body._revealedMarks === review.answer_hash) revealMarks(body, review.answer_hash);
    summary.hidden = [...summary.children].every(child => child.hidden);
    if (body.classList.contains('thread-history-answer-body')) {
      body._agentModels?.remove();
      // Beside "Thought for …", where the live turn shows them
      // (agent-delegation.js); a row of their own only without that line.
      const activity = body.parentElement?.querySelector(':scope > * > .agent-activity > summary');
      const models = node(activity ? 'span' : 'div', 'agent-inline-models agent-history-models');
      const stack = node('span', 'agent-model-stack'); models.append(stack); stackTaps(stack);
      const seen = new Set();
      for (const context of contexts) for (const answer of context.answers) {
        const key = answer.model || answer.label;
        if (seen.has(key)) continue;
        seen.add(key);
        const button = node('button', 'agent-inline-model'); button.type = 'button';
        button.title = answer.label; button.setAttribute('aria-label', `Read ${answer.label}`);
        button.append(App.createModelMark?.(answer) || node('span', 'model-mark-fallback', answer.label.slice(0, 1)));
        button.addEventListener('click', () => App.answerReader?.openContext(context, { model: answer.provider, trigger: button }));
        stack.append(button);
      }
      if (activity) {
        // A click on a mark opens its answer, not the activity.
        models.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
        activity.append(models);
      } else {
        // Above the result card of a checked text, if the answer has one.
        (body._passageCard?.parentNode === body.parentNode ? body._passageCard : body).before(models);
      }
      body._agentModels = models;
    }
    contexts.forEach(c => App.answerReader?.refreshContext(c));
  }
  // The reader context of one comparison of a rendered review, e.g. for the
  // "View answer" link of a checked sentence in the passage card.
  function contextFor(review, comparisonId) {
    const key = `agent-evidence:${comparisonId}`;
    // While a run is live the review row may not be built yet for this exact
    // review object; the last built context of the comparison still opens.
    return (review && activityContexts.get(review) || []).find(c => c.key === key) || contextsByKey.get(key) || null;
  }
  App.agentReview = { render, renderActivity, failureNote, wrapUpNote, failureReason, contextFor, shownText, unread, noteCounts,
    correctionUnchecked, headNote, liveProgress, refiningProgress, unreviewedBySetting };
})();
