import {describe, it, expect} from 'vitest';
import {loadScripts} from './helpers/appWindow.mjs';

describe('source citation identity', () => {
  it('keeps numerical notation literal in new consensus while model answers and legacy citations remain linked', () => {
    const {window,document}=loadScripts(['static/js/sources.js'], {body:'<div id="consensusAnswerBody" data-source-references="none">The vector is [1]. <code>[S1]</code></div><div id="modelAnswer">Original answer [S1]</div><div class="consensus-answer-body" id="legacy">Saved answer [S1]</div>'});
    const sources=[{id:'S1',url:'https://example.com',title:'Original source'}];
    for (const id of ['consensusAnswerBody','modelAnswer','legacy']) window.linkifySourceTags(document.getElementById(id),sources);
    expect(document.getElementById('consensusAnswerBody').textContent).toBe('The vector is [1]. [S1]');
    expect(document.querySelector('#consensusAnswerBody a')).toBeNull();
    expect(document.querySelector('#modelAnswer a')).not.toBeNull();
    expect(document.querySelector('#legacy .src-ref')).not.toBeNull();
  });
  it('resolves sparse IDs by identity and leaves missing citations unresolved', () => {
    const {window} = loadScripts(['static/js/sources.js']);
    const sources = [{id: 'S2', url: 'https://two.example'}, {id: 'S7', url: 'https://seven.example'}];
    const refs = window.getSourceRefs('[S1] [S2] [S7]', sources);
    expect(refs.map(item => item.src?.url || null)).toEqual([null, 'https://two.example', 'https://seven.example']);
  });
  it('normalizes numeric IDs without resolving ambiguous duplicate IDs', () => {
    const {window} = loadScripts(['static/js/sources.js']);
    const refs = window.getSourceRefs('[S2] [S3]', [{id: 2, url: 'https://two.example'},
      {id: 'S3', url: 'https://a.example'}, {id: '3', url: 'https://b.example'}]);
    expect(refs[0].src.url).toBe('https://two.example');
    expect(refs[1].src).toBeNull();
  });
  it('keeps positional lookup solely for legacy entries without an ID', () => {
    const {window} = loadScripts(['static/js/sources.js']);
    const legacy = {url: 'https://legacy.example'};
    expect(window.getSourceRefs('[1] [2]', [legacy, {id: 'S9', url: 'https://nine.example'}]).map(item => item.src)).toEqual([legacy, null]);
  });
  it('turns a lower-case tag into its pill instead of dropping it', () => {
    const {window, document} = loadScripts(['static/js/sources.js'], {body: '<div class="consensus-answer-body" id="legacy">Saved answer [s1].</div>'});
    window.linkifySourceTags(document.getElementById('legacy'), [{id: 'S1', url: 'https://example.com/a'}]);
    expect(document.querySelector('#legacy .src-ref')?.dataset.sourceNumber).toBe('1');
  });
  it('maps a sparse list by its own IDs, a source without one by its place', () => {
    const {window} = loadScripts(['static/js/sources.js'], {before(target) { target.App = {state: {set() {}}}; }});
    const prepared = window.App.prepareResponseSourcesForEvidence('Two [S2], three [S3].', [
      {id: 'S2', url: 'https://two.example'}, {id: 'S3', url: 'https://three.example'}], []);
    expect(prepared.markdown).toBe('Two [1], three.[2]');
    const unnamed = window.App.prepareResponseSourcesForEvidence('First [1], second [S2].', [
      {url: 'https://first.example'}, {url: 'https://second.example'}], []);
    expect(unnamed.markdown).toBe('First [1], second.[2]');
  });
});

describe('formulas are notation, not citations', () => {
  const boot = body => loadScripts(['static/js/math-render.js', 'static/js/sources.js'], {
    body, before(target) { target.App = {state: {set() {}}}; }});

  it('renumbers the citations around a formula and leaves the formula as written', () => {
    const {window} = boot();
    const sources = [{id: 'S1', url: 'https://one.example'}, {id: 'S2', url: 'https://two.example'}];
    const earlier = [{id: 'S1', url: 'https://earlier.example'}];
    const answer = String.raw`For $x \in [0, 1]$ and $$f([1, 2]).$$ it holds [S1]. It costs $5 [S2] and $10.`;
    expect(window.App.prepareResponseSourcesForEvidence(answer, sources, earlier).markdown)
      .toBe(String.raw`For $x \in [0, 1]$ and $$f([1, 2]).$$ it holds.[2] It costs $5 [3] and $10.`);
  });

  it('puts no pill into a formula of a rendered answer', () => {
    const {window, document} = boot(String.raw`<div class="consensus-answer-body" id="answer">Interval \(x \in [1, 2]\) holds [S1].</div>`);
    const answer = document.getElementById('answer');
    window.linkifySourceTags(answer, [{id: 'S1', url: 'https://one.example'}, {id: 'S2', url: 'https://two.example'}]);
    expect(answer.textContent).toContain(String.raw`\(x \in [1, 2]\)`);
    expect([...answer.querySelectorAll('.src-ref')].map(pill => pill.dataset.sourceNumber)).toEqual(['1']);
  });
});
