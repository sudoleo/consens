import {expect, it, vi} from 'vitest';
import {marked} from 'marked';
import DOMPurify from 'dompurify';
import {loadScripts} from './helpers/appWindow.mjs';

function setup() {
  return loadScripts(['static/js/sources.js', 'static/js/markdown-stream.js', 'static/js/agent-review.js', 'static/js/agent-review-panels.js'], {
    body: '<section><div id="agentAnswerBody" class="consensus-answer-body"></div></section>',
    before(w) {
      w.marked = marked; w.DOMPurify = DOMPurify(w);
      w.App = {answerReader: {openContext: vi.fn(), refreshContext: vi.fn()}};
    }
  });
}
function render(w, markdown, evidence = {}, review = null) {
  const body = w.document.getElementById('agentAnswerBody');
  body.dataset.markdown = markdown;
  w.injectMarkdown(body, markdown, []);
  w.App.agentReview.render(body, review, evidence);
  return body;
}
function sourcePanel(w) {
  w.document.querySelector('.agent-evidence-link[data-section="sources"]').click();
  return w.App.answerReader.openContext.mock.calls.at(-1)[0].renderPanel('sources');
}

it('turns parenthesized paper URLs into source pills with their original titles', () => {
  const {window: w, dom} = setup();
  const markdown = 'Verwandte Arbeiten: Self-Consistency (https://arxiv.org/abs/2203.07186), FrugalGPT (https://arxiv.org/abs/2305.05176), RouteLLM (https://arxiv.org/abs/2406.18665).';
  const body = render(w, markdown);
  expect(body.textContent.trim()).toBe('Verwandte Arbeiten: Self-Consistencyarxiv.org, FrugalGPTarxiv.org, RouteLLM.arxiv.org');
  expect([...body.querySelectorAll('.src-ref')].map(a => a.dataset.sourceNumber)).toEqual(['1', '2', '3']);
  expect([...body.querySelectorAll('.src-ref')].map(a => a.sourceData.title)).toEqual(['Self-Consistency', 'FrugalGPT', 'RouteLLM']);
  expect(body.querySelectorAll('a:not(.src-ref)')).toHaveLength(0);
  expect([...sourcePanel(w).querySelectorAll('a')].map(a => a.textContent)).toEqual(['Self-Consistency', 'FrugalGPT', 'RouteLLM']);
  expect(body.dataset.markdown).toBe(markdown);
  for (const ref of body.querySelectorAll('.src-ref')) {
    expect(ref.target).toBe('_blank');
    expect(ref.rel).toBe('noopener noreferrer');
    expect(ref.getAttribute('aria-label')).toBe('Source: arxiv.org');
    expect(ref.querySelector('.src-ref-favicon').getAttribute('src')).toBe('/api/topics/favicon?d=arxiv.org');
  }
  dom.window.close();
});

it('deduplicates repeated URLs and preserves named link formatting, code, math notation and unsafe links', () => {
  const {window: w, dom} = setup();
  const markdown = 'Read [**the paper**](https://example.org/paper). Again (https://example.org/paper#section). Vector [1].\n\n`https://code.example`\n\n```text\nhttps://block.example\n```\n\n[Account](https://user:secret@example.org/private) [Email](mailto:person@example.org) [Local](#section)';
  const body = render(w, markdown);
  expect([...body.querySelectorAll('.src-ref')].map(a => a.dataset.sourceNumber)).toEqual(['1', '1']);
  expect([...body.querySelectorAll('.src-ref-label')].map(a => a.textContent)).toEqual(['example.org', 'example.org']);
  expect(body.querySelector('strong').textContent).toBe('the paper');
  expect(body.textContent).toContain('Vector [1]');
  expect(body.querySelector('code').textContent).toBe('https://code.example');
  expect(body.querySelector('pre').textContent).toContain('https://block.example');
  expect(sourcePanel(w).querySelectorAll('a')).toHaveLength(1);
  dom.window.close();
});

it('maps explicit source IDs by identity without turning numeric notation or ambiguous IDs into citations', () => {
  const {window: w, dom} = setup();
  const sources = [{id: 'S7', url: 'https://example.org/seven', title: 'Seven'},
    {id: 'S2', url: 'https://example.org/two', title: 'Two'}, {id: 'S2', url: 'https://other.org/two', title: 'Other'}];
  const body = render(w, 'Fact [S7]. Vector [1]. Ambiguous [S2]. Missing [S9].', {sources});
  expect(body.querySelectorAll('.src-ref')).toHaveLength(1);
  expect(body.querySelector('.src-ref').href).toBe(sources[0].url);
  expect(body.textContent).toContain('Vector [1]. Ambiguous [S2]. Missing [S9].');
  dom.window.close();
});

it('reformats streamed text and updates metadata without borrowing another turn or replacing focused references', () => {
  const {window: w, dom} = setup();
  const url = 'https://example.org/report';
  let body = render(w, `A finding (${url}).`, {key: 'turn-a'});
  const reference = body.querySelector('.src-ref'); reference.focus();
  const icon = reference.querySelector('.src-ref-favicon');
  const label = reference.querySelector('.src-ref-label');
  const changes = new w.MutationObserver(() => {});
  changes.observe(reference, {childList: true, attributes: true, subtree: true});
  w.App.agentReview.render(body, null, {key: 'turn-a', sources: [{url, title: 'Published report'}]});
  expect(w.document.activeElement).toBe(reference);
  expect(reference.sourceData.title).toBe('Published report');
  expect(reference.querySelector('.src-ref-favicon')).toBe(icon);
  expect(reference.querySelector('.src-ref-label')).toBe(label);
  expect(changes.takeRecords()).toHaveLength(0);
  icon.dispatchEvent(new w.Event('error'));
  const globe = reference.querySelector('.src-ref-glyph');
  expect(globe).toBeTruthy();
  w.App.agentReview.render(body, null, {key: 'turn-a', sources: [{url, title: 'New title'}]});
  expect(reference.querySelector('.src-ref-glyph')).toBe(globe);
  expect(reference.sourceData.title).toBe('New title');
  changes.disconnect();
  body = render(w, `A finding (${url}). More streamed text.`, {key: 'turn-a', sources: [{url, title: 'Published report'}]});
  expect(body.querySelectorAll('.src-ref')).toHaveLength(1);
  w.currentEvidenceSources = [{id: 'S1', url: 'https://wrong.example'}];
  body = render(w, 'Old answer (https://old.example/original).', {key: 'old-turn'});
  expect(body.querySelector('.src-ref').href).toBe('https://old.example/original');
  expect(sourcePanel(w).querySelectorAll('a')).toHaveLength(1);
  dom.window.close();
});

it('applies citations after review markers without changing the checked answer or its version binding', () => {
  const {window: w, dom} = setup();
  const markdown = 'A claim (https://example.org/evidence).';
  const review = {status: 'succeeded', answer_version: 1, answer_hash: 'hash',
    versions: [{id: 1, text: markdown, hash: 'hash'}],
    comparisons: [{id: 'c1', basis_hash: 'basis', question: 'Question', answers: [], status: 'succeeded'}],
    checks: [{comparison_id: 'c1', basis_hash: 'basis', answer_hash: 'hash', status: 'succeeded', differences_data: {differences: []}}]};
  w.renderStoredConsensusClaims = vi.fn(body => expect(body.textContent).toContain('https://example.org/evidence'));
  const body = render(w, markdown, {}, review);
  expect(w.renderStoredConsensusClaims).toHaveBeenCalledTimes(1);
  expect(body.querySelector('.src-ref').dataset.sourceNumber).toBe('1');
  expect(body.dataset.markdown).toBe(review.versions[0].text);
  // A clean check needs no words under the answer.
  expect(w.document.querySelector('.agent-review-status').hidden).toBe(true);
  w.injectMarkdown(body, markdown, []);
  w.App.agentReview.render(body, review);
  expect(body.querySelectorAll('.src-ref')).toHaveLength(1);
  dom.window.close();
});

it('follows the end of the sentence also where a review marked it by itself', () => {
  const {window: w, dom} = setup();
  const body = w.document.createElement('div');
  const url = 'https://example.org/evidence', sources = [{url, title: 'Evidence'}];
  body.innerHTML = `<p><span class="cx-claim">So the </span><a href="${url}">official page</a><span class="cx-claim">.</span> More.</p>`;
  w.linkifyAgentSources(body, sources);
  expect(body.textContent).toBe('So the official page.example.org More.');
  // The mark goes on past the full stop: the pill keeps its place.
  body.innerHTML = `<p>So the <a href="${url}">official page</a><span class="cx-claim">. More.</span></p>`;
  w.linkifyAgentSources(body, sources);
  expect(body.textContent).toBe('So the official pageexample.org. More.');
  dom.window.close();
});

it('lets a pill stand in for a link label that only repeats its domain', () => {
  const {window: w, dom} = setup();
  const markdown = '- Plattform (über seine Website [njaped.no](https://njaped.no/)) und Diagnostik.\n'
    + '- Als Profi geführt ([mywhooshinfo.com](https://mywhooshinfo.com/rider/1)).';
  const body = render(w, markdown);
  const [first, second] = body.querySelectorAll('li');
  // The domain is written once — inside the pill — and the prose keeps its place.
  expect(first.textContent).toBe('Plattform (über seine Website njaped.no) und Diagnostik.');
  expect(first.querySelector('.src-ref .src-ref-label').textContent).toBe('njaped.no');
  expect(first.querySelector('.src-ref').classList.contains('is-compact')).toBe(false);
  // A link that is only a citation in brackets loses the brackets and follows the punctuation.
  expect(second.textContent).toBe('Als Profi geführt.mywhooshinfo.com');
  expect(second.querySelector('.src-ref').getAttribute('href')).toBe('https://mywhooshinfo.com/rider/1');
  expect(body.dataset.markdown).toBe(markdown);
  dom.window.close();
});

it('turns a named link alone in brackets into a pill with its words, without the brackets', () => {
  const {window: w, dom} = setup();
  const sources = [{url: 'https://www.wsj.com/tech/astra', title: 'OpenAI pulls model'}];
  // The form most models cite in.
  const markdown = '- Aus internen Tests gestrichen worden ([WSJ](https://www.wsj.com/tech/astra)).\n'
    + '- Terra am 26.10. ([Check vom 2.11.](https://omniakey.com/check))\n'
    + '- Laut [Reuters](https://www.reuters.com/a) war es anders.';
  const body = render(w, markdown, {sources});
  const [wsj, check, reuters] = body.querySelectorAll('li');
  expect(wsj.textContent).toBe('Aus internen Tests gestrichen worden.WSJ');
  expect(wsj.querySelector('.src-ref .src-ref-label').textContent).toBe('WSJ');
  expect(wsj.querySelector('.src-ref').getAttribute('href')).toBe(sources[0].url);
  expect(wsj.querySelector('.src-ref').getAttribute('aria-label')).toBe('Source: WSJ');
  expect(wsj.querySelector('.src-ref-favicon').getAttribute('src')).toBe('/api/topics/favicon?d=wsj.com');
  expect(check.textContent).toBe('Terra am 26.10.Check vom 2.11.');
  // Inside a sentence the words stay where they are, and the pill names the domain.
  expect(reuters.textContent).toBe('Laut Reutersreuters.com war es anders.');
  expect(body.dataset.markdown).toBe(markdown);
  // A later pass (streaming, review) keeps the words in the pill.
  w.App.agentReview.render(body, null, {sources});
  expect(wsj.querySelector('.src-ref-label').textContent).toBe('WSJ');
  // Copied as text it is the citation it was: "(WSJ)".
  expect(w.App.sourceRefs.plainText(wsj.querySelector('.src-ref'))).toBe(' (WSJ)');
  dom.window.close();
});

it('finds the brackets of a citation that sentence marks put into spans of their own', () => {
  const {window: w, dom} = setup();
  const body = w.document.getElementById('agentAnswerBody');
  body.innerHTML = '<p><span class="cx-claim">Gestrichen worden (</span><a href="https://www.wsj.com/a">WSJ</a>'
    + '<span class="cx-claim">).</span> Weiter.</p>';
  const link = body.querySelector('a');
  // Marks keep out of the link's words: they leave the text for the pill.
  expect(w.isBareSourceLink(link)).toBe(true);
  w.linkifyAgentSources(body, [{url: 'https://www.wsj.com/a'}]);
  expect(body.textContent).toBe('Gestrichen worden.WSJ Weiter.');
  expect(body.querySelector('.src-ref-label').textContent).toBe('WSJ');
  body.innerHTML = '<p>Laut <a href="https://www.wsj.com/a">WSJ</a> war es so.</p>';
  expect(w.isBareSourceLink(body.querySelector('a'))).toBe(false);
  dom.window.close();
});

it('turns named links that only cite into pills with their words', () => {
  const {window: w, dom} = setup();
  const markdown = '- Hinter den Flaggschiffen und Kimi. [Artificial Analysis](https://artificialanalysis.ai/qwen), [Trending Topics](https://www.trendingtopics.eu/qwen)\n'
    + '- Alle Werte sind **vom Hersteller:** [TNW](https://thenextweb.com/qwen)\n'
    + '- Besserer Score (48,5 statt 37,9). [FreakyJolly](https://www.freakyjolly.com/qwen)\n'
    + '- Laut [Reuters](https://www.reuters.com/a) war es anders. Mehr bei [AP](https://apnews.com/b) dazu.\n'
    + '- [Docs](https://docs.example.org/start)\n'
    + '- [Website](https://project.example/), [Repo](https://code.example/project)\n'
    + '- Hinter Kimi [Mint](https://www.livemint.com/qwen).';
  const body = render(w, markdown);
  const [run, colon, single, inside, alone, list, unfinished] = body.querySelectorAll('li');
  // The names stood there twice: as words and as the pill's domain.
  expect(run.textContent).toBe('Hinter den Flaggschiffen und Kimi. Artificial Analysis+1');
  expect(run.querySelectorAll('.src-ref')).toHaveLength(1);
  expect(run.querySelector('.src-ref').getAttribute('aria-label')).toBe('Source: Artificial Analysis (and 1 more)');
  expect(run.querySelector('.src-ref-favicon').getAttribute('src')).toBe('/api/topics/favicon?d=artificialanalysis.ai');
  expect(w.App.sourceRefs.plainText(run.querySelector('.src-ref'))).toBe(' (Artificial Analysis, Trending Topics)');
  expect(colon.textContent).toBe('Alle Werte sind vom Hersteller: TNW');
  expect(single.textContent).toBe('Besserer Score (48,5 statt 37,9). FreakyJolly');
  // Inside a sentence the words stay; so they do for one link alone in its
  // line, where the name is what the line says, and in a sentence that has
  // not ended. Two or more links that are all their line holds are a line
  // of sources.
  expect(inside.textContent).toBe('Laut Reutersreuters.com war es anders. Mehr bei APapnews.com dazu.');
  expect(alone.textContent).toBe('Docsdocs.example.org');
  expect(list.textContent).toBe('Website+1');
  expect(unfinished.textContent).toBe('Hinter Kimi Mint.livemint.com');
  expect(body.dataset.markdown).toBe(markdown);
  // A later pass (streaming, review) keeps the words in the pill.
  w.App.agentReview.render(body, null, {});
  expect(run.querySelector('.src-ref-label').textContent).toBe('Artificial Analysis');
  dom.window.close();
});

it('keeps the pill of such a citation while the next link of its run is half written', () => {
  const {window: w, dom} = setup();
  const body = w.document.getElementById('agentAnswerBody');
  const stream = markdown => {
    w.injectMarkdown(body, markdown, []);
    const sources = [...body.querySelectorAll('a[href]')].map(link => ({url: link.getAttribute('href')}));
    if (sources.length) w.linkifyAgentSources(body, sources);
    return body.querySelector('.src-ref-label')?.textContent;
  };
  const first = 'Hinter Kimi. [Artificial Analysis](https://artificialanalysis.ai/qwen)';
  // The link, a comma, the next label, its address arriving, both links.
  for (const tail of ['', ', ', ', [Trending To', ', [Trending Topics](', ', [Trending Topics](https://www.trendingtop']) {
    expect(stream(first + tail), tail).toBe('Artificial Analysis');
  }
  expect(stream(`${first}, [Trending Topics](https://www.trendingtopics.eu/qwen)`)).toBe('Artificial Analysis');
  expect(body.querySelector('.src-ref-more').textContent).toBe('+1');
  // Words after it make it part of a sentence again.
  expect(stream(`${first} misst das anders.`)).toBe('artificialanalysis.ai');
  expect(body.textContent).toContain('Artificial Analysis');
  // A line of sources: alone the first link keeps its words, with the next
  // one arriving it cites.
  const line = '[Trending Topics](https://www.trendingtopics.eu/qwen)';
  expect(stream(line)).toBe('trendingtopics.eu');
  expect(stream(`${line}, `)).toBe('trendingtopics.eu');
  for (const tail of [', [Mark', ', [MarkTechPost](https://www.marktech', ', [MarkTechPost](https://www.marktechpost.com/qwen)']) {
    expect(stream(line + tail), tail).toBe('Trending Topics');
  }
  dom.window.close();
});

// The links at the end of the line before a link were taken off with a
// pattern, which an engine that backtracks reads in twice the time per link
// wherever words follow them (public_markdown.py: 24 links, 10 s). Read
// from the end, every line decides as the pattern did.
it('decides a link after any line of links, blanks and words as the pattern did', () => {
  const {window: w, dom} = setup();
  const mark = String.fromCharCode(0xFFFC);
  const pattern = new RegExp(`(?:\\s*${mark}[\\s,;]*)*$`);
  const sentenceEnd = /[.!?:…]["'”“’»«)\]]*\s*$/;
  // The final link stands last in its line: only what comes before it counts.
  const cites = line => {
    const said = line.replace(pattern, '');
    return said.trim() ? sentenceEnd.test(said) : line.includes(mark);
  };
  const body = w.document.getElementById('agentAnswerBody');
  const decide = pieces => {
    body.innerHTML = `<p>${pieces.map((piece, index) => piece === mark
      ? `<a href="https://s${index}.example.org/p">Name ${index}</a>` : piece).join('')}`
      + '<a href="https://final.example.org/x">Final</a></p>';
    return w.isBareSourceLink(body.querySelector('a:last-child'));
  };
  let seed = 20261121;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const parts = [mark, ' ', ', ', ',', ';', '\t', '\n', 'a', 'Text.', ' '];
  const outcomes = new Set();
  for (let round = 0; round < 300; round += 1) {
    const pieces = Array.from({length: Math.floor(random() * 13)}, () => parts[Math.floor(random() * parts.length)]);
    const expected = cites(pieces.join(''));
    expect(decide(pieces), JSON.stringify(pieces.join(''))).toBe(expected);
    outcomes.add(expected);
  }
  expect(outcomes.size).toBe(2);
  // A row of links before more words: the last link is part of a sentence.
  const row = ['Quellen: ', ...Array.from({length: 26}, (_, index) => index ? [', ', mark] : [mark]).flat(), ' und '];
  expect(decide(row)).toBe(false);
  expect(decide([...row.slice(0, -1), '. '])).toBe(true);
  dom.window.close();
});

it('keeps sentence marks out of a link that only cites, and reads the line through them', () => {
  const {window: w, dom} = setup();
  const body = w.document.getElementById('agentAnswerBody');
  body.innerHTML = '<ul><li><span class="cx-claim">Hinter Kimi.</span> <a href="https://artificialanalysis.ai/a">Artificial Analysis</a>, '
    + '<a href="https://www.trendingtopics.eu/b">Trending Topics</a><ul><li>Darunter ein Punkt.</li></ul></li></ul>';
  const [first, second] = body.querySelectorAll('a');
  expect(w.isBareSourceLink(first)).toBe(true);
  expect(w.isBareSourceLink(second)).toBe(true);
  w.linkifyAgentSources(body, [{url: 'https://artificialanalysis.ai/a'}, {url: 'https://www.trendingtopics.eu/b'}]);
  expect(body.querySelector('li').firstElementChild.nextElementSibling.matches('.src-ref.is-group')).toBe(true);
  expect(body.querySelector('.src-ref-label').textContent).toBe('Artificial Analysis');
  // A break ends the line: after it the link stands alone in its own.
  body.innerHTML = '<p>Erste Zeile.<br><a href="https://artificialanalysis.ai/a">Artificial Analysis</a></p>';
  expect(w.isBareSourceLink(body.querySelector('a'))).toBe(false);
  dom.window.close();
});

it('collapses adjacent citations into one pill and lists every source in the teaser', () => {
  const {window: w, dom} = setup();
  const sources = [{url: 'https://uci.org/a', title: 'UCI ranking'}, {url: 'https://pcs.example/b', title: 'Rider profile'},
    {url: 'https://wiki.example/c', title: 'Encyclopedia'}];
  const body = render(w, 'Several reports confirm it [S1][S2], [S3]. Later (https://uci.org/a, https://pcs.example/b).', {sources});
  const pills = body.querySelectorAll('.src-ref');
  expect(pills).toHaveLength(2);
  expect(pills[0].dataset.sourceNumbers).toBe('1 2 3');
  expect(pills[0].querySelector('.src-ref-label').textContent).toBe('uci.org');
  expect(pills[0].querySelector('.src-ref-more').textContent).toBe('+2');
  expect(pills[0].getAttribute('aria-label')).toBe('Source: uci.org (and 2 more)');
  expect(pills[1].dataset.sourceNumbers).toBe('1 2');
  expect(body.textContent.trim()).toBe('Several reports confirm it.uci.org+2 Later.uci.org+1');
  pills[0].dispatchEvent(new w.Event('pointerover', {bubbles: true}));
  const teaser = w.document.getElementById('sourceTeaser');
  expect([...teaser.querySelectorAll('.source-teaser-title')].map(n => n.textContent))
    .toEqual(['UCI ranking', 'Rider profile', 'Encyclopedia']);
  expect(teaser.textContent).toContain('3 sources');
  // Re-rendering the same body keeps the pill element (focus/hover survive).
  w.App.agentReview.render(body, null, {sources});
  expect(body.querySelector('.src-ref')).toBe(pills[0]);
  expect(body.querySelector('.src-ref').dataset.sourceNumbers).toBe('1 2 3');
  expect(sourcePanel(w).querySelectorAll('a')).toHaveLength(3);
  dom.window.close();
});

it('shows only the favicon when the domain is already written before the citation', () => {
  const {window: w, dom} = setup();
  const sources = [{url: 'https://www.example.org/report', title: 'Report'}];
  const body = render(w, 'According to example.org [S1], prices rose. Elsewhere [S1].', {sources});
  const [compact, full] = body.querySelectorAll('.src-ref');
  expect(compact.classList.contains('is-compact')).toBe(true);
  expect(compact.getAttribute('aria-label')).toBe('Source: example.org');
  expect(full.classList.contains('is-compact')).toBe(false);
  expect(w.App.sourceRefs.plainText(compact)).toBe('');
  expect(w.App.sourceRefs.plainText(full)).toBe(' (example.org)');
  dom.window.close();
});

it('replaces a failed favicon with the globe box instead of a broken image', () => {
  const {window: w, dom} = setup();
  const body = render(w, 'A finding (https://njaped.no/page).');
  const icon = body.querySelector('.src-ref-favicon');
  icon.dispatchEvent(new w.Event('error'));
  expect(body.querySelector('.src-ref img')).toBeNull();
  const glyph = body.querySelector('.src-ref .src-ref-glyph');
  // The globe is drawn by source-pill.css, the same as on the public pages;
  // no 8-px letter is left in it.
  expect(glyph.textContent).toBe('');
  expect(glyph.getAttribute('aria-hidden')).toBe('true');
  dom.window.close();
});

// Muse Ember cites with footnotes: "[^1]" stood raw in the text and the
// definitions ran together in one paragraph.
it('shows footnotes as raised numbers and each definition as its own line with its source pill', () => {
  const {window: w, dom} = setup();
  const markdown = 'Für morgen liegt es bei ca. **65 %**.[^1] Bestätigt ist nichts.[^2]\n\n'
    + 'Kurz: Morgen ist der Favorit.\n\n'
    + '[^1]: Polymarket – GPT Astra 6.3+ released on…? [polymarket.com](https://polymarket.com/event/astra)\n'
    + '[^2]: [TestingCatalog – OpenAI routes some Codex users](https://www.testingcatalog.com/astra)\n'
    + '[^note]: https://cellcog.com/astra\n'
    + '  continues on an indented line.';
  const body = render(w, markdown);
  expect(body.textContent).not.toContain('[^');
  expect([...body.querySelectorAll('.md-footnote-ref')].map(sup => sup.textContent)).toEqual(['1', '2']);
  const notes = [...body.querySelectorAll('p.md-footnote')];
  expect(notes.map(note => note.querySelector('.md-footnote-label').textContent)).toEqual(['1', '2', 'note']);
  // The link that names its site becomes that site's pill, a named link keeps its words with the pill.
  expect([...notes[0].querySelectorAll('.src-ref-label')].map(label => label.textContent)).toEqual(['polymarket.com']);
  expect(notes[1].textContent).toContain('TestingCatalog – OpenAI routes some Codex users');
  expect(notes[1].querySelector('.src-ref')).not.toBeNull();
  // A bare address in a definition is a link, not a link definition that vanishes.
  expect(notes[2].querySelector('a[href="https://cellcog.com/astra"], .src-ref')).not.toBeNull();
  expect(notes[2].textContent).toContain('continues on an indented line.');
  expect(sourcePanel(w).querySelectorAll('a')).toHaveLength(3);
  expect(body.dataset.markdown).toBe(markdown);
  dom.window.close();
});

it('leaves footnote syntax in code alone and lets a definition end a paragraph without a blank line', () => {
  const {window: w, dom} = setup();
  const body = render(w, 'Regex `[^a-z]` and:\n\n```\n[^1]: not a note\n```\n\nText.[^1]\n[^1]: The note.');
  expect(body.querySelector('code').textContent).toBe('[^a-z]');
  expect(body.querySelector('pre').textContent).toContain('[^1]: not a note');
  expect(body.querySelector('p.md-footnote').textContent).toBe('1 The note.');
  expect(body.querySelector('.md-footnote-ref').textContent).toBe('1');
  dom.window.close();
});

it('asks for a lazy favicon before it names its address, so a closed history loads none', () => {
  const {window: w, dom} = setup();
  const seen = [];
  Object.defineProperty(w.HTMLImageElement.prototype, 'src', {
    set(value) { seen.push([value, this.loading]); this.setAttribute('src', value); },
  });
  const src = {url: 'https://arxiv.org/abs/1', title: 'Paper'};
  w.createSourceRef([{src, token: src.url}]);
  w.prependSourceFavicon(w.document.createElement('a'), src);
  expect(seen).toEqual([['/api/topics/favicon?d=arxiv.org', 'lazy'], ['/api/topics/favicon?d=arxiv.org', 'lazy']]);
  dom.window.close();
});
