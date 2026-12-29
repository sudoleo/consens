// The reader loads with the first opened panel. Its notes and the
// corrections on the answer share the same passages and counts.
window.App.agentReview.installPanels(({ node, states, decisive, issueText, failureReason, readKey, AUDIT_DONE, AUDIT_ENDED,
  KIND_RANK, kindOf, noteCounts, passSummary, unreviewed, phrases, reviewerLabel, reviewerName,
  plainWords, auditNote, correctionTitle, correctedPassage }) => {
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
    if (review.status === 'cancelled') return noteCounts(review.audit).total ? 'Stopped. These notes came while the agent was working.' : 'Review stopped';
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

  return { evidenceStatus, sourcePanel, auditPanel };
});
