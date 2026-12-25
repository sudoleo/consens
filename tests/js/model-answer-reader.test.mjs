import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { ENGLISH_QUESTION, GERMAN_SCRIPTS, settleGerman, useGerman } from "./helpers/german.mjs";

const contexts = [];
// `markdown`: the real renderer (markdown-stream.js) with a stand-in for
// diagram-render.js, as in tests/js/markdown-svg.test.mjs.
const MARKDOWN_SCRIPTS = [
  "static/vendor/marked/12.0.2/marked.min.js",
  "static/vendor/dompurify/3.5.2/dist/purify.min.js",
  "static/js/markdown-stream.js"
];
function boot({ desktop = true, german = false, markdown = false, composer = "" } = {}) {
  let visible = null;
  const ctx = loadScripts([...(german ? GERMAN_SCRIPTS : []), ...(markdown ? MARKDOWN_SCRIPTS : []),
    "static/js/answer-reader-gate.js", "static/js/model-answer-reader.js"], {
    body: `<button id="agentModeAnswersToggle"><span class="consensus-tab-label">Compare answers</span></button>
      <button type="button" id="compareWidthToggle" aria-pressed="false"></button>
      ${composer}<div id="threadHistory"></div><div class="response-section"><div class="response-box" id="openaiResponse"><div class="collapsible-content"></div></div></div>`,
    before(window) {
      if (german) useGerman(window);
      window.matchMedia = query => ({ matches: query.includes("1400") ? desktop : desktop, addEventListener() {} });
      window.HTMLDialogElement.prototype.show = function () { this.open = true; };
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; };
      window.HTMLElement.prototype.scrollIntoView = vi.fn();
      window.scrollTo = vi.fn();
      if (markdown) {
        window.ConsensusDiagram = { key: source => `k${source.length}`, isSvg: source => /^\s*<svg[\s>]/.test(source),
          settled: () => false, warm: vi.fn(), render: vi.fn() };
      } else {
        window.injectMarkdown = vi.fn((el, text) => {
          const p = window.document.createElement("p"); p.textContent = text; el.replaceChildren(p);
        });
      }
      window.App = {
        modelPrefs: [{ key: "OpenAI", responseId: "openaiResponse", textId: "openaiLabel" }],
        COMPARE_WIDE_KEY: "consensio.compareWide.v1",
        runRegistry: { visible: () => visible },
      };
    }
  });
  contexts.push(ctx);
  return { ...ctx, reader: ctx.window.App.answerReader,
    project(context) { visible = context; ctx.window.App.answerReader.project(context); } };
}
function run(id = "r1", options = {}) {
  return {
    runId: id, question: `Question ${id}`, config: { agentMode: true, providers: [
      { provider: "OpenAI", modelLabel: "GPT" }, { provider: "Anthropic", modelLabel: "Claude" }
    ] }, consensus: {}, modelResults: {
      OpenAI: { text: `GPT answer ${id}`, status: "complete", sources: [{ title: "First source", url: "https://example.com/first" }] },
      Anthropic: { text: `Claude answer ${id}`, status: "streaming" }
    }, ...options
  };
}
function archive(ctx, id = "t1") {
  const turn = { turn_id: id, question: `Archived ${id}`, consensus: "Saved consensus",
    model_answers: { OpenAI: { answer: `Saved GPT ${id}`, model_label: "Old GPT", sources: [{title: "Saved source", url: "https://example.com/saved"}] },
      Anthropic: { answer: `Saved Claude ${id}`, model_label: "Old Claude" } } };
  const node = ctx.document.createElement("article"); node.className = "thread-history-turn";
  const tabs = ctx.document.createElement("div"); node.appendChild(tabs);
  ctx.reader.registerTurn(node, turn, tabs);
  ctx.document.getElementById("threadHistory").appendChild(node);
  return { node, turn, button: tabs.querySelector("button") };
}
afterEach(() => { contexts.splice(0).forEach(ctx => ctx.dom.window.close()); });

describe("model answer reader docking", () => {
  it("keeps the line that opened it where it was when the column narrows (Apple audit A8)", () => {
    const ctx = boot();
    const { document, window } = ctx;
    let scrollY = 1000;
    Object.defineProperty(window, "scrollY", { get: () => scrollY, configurable: true });
    window.scrollTo = vi.fn(({ top }) => { scrollY = top; });
    const column = document.createElement("div"); column.className = "container";
    const trigger = document.createElement("button"); trigger.className = "consensus-tab";
    column.append(trigger); document.body.append(column);
    // Docked, the narrower column wraps every line: the trigger lands 140 px lower.
    trigger.getBoundingClientRect = () => ({ top: (document.body.classList.contains("answer-reader-docked") ? 440 : 300) - (scrollY - 1000),
      bottom: 0, height: 20 });
    trigger.getBoundingClientRect = (base => () => { const box = base(); box.bottom = box.top + 20; return box; })(trigger.getBoundingClientRect);
    ctx.project(run());
    trigger.focus();
    ctx.reader.openPanel("sources", trigger);
    expect(document.body.classList.contains("answer-reader-docked")).toBe(true);
    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1140, behavior: "instant" }));
    expect(trigger.getBoundingClientRect().top).toBe(300);
  });
});

describe("comparison width", () => {
  it("widens on request, keeps the choice on this device and holds the line being read", () => {
    const ctx = boot();
    const { document, window } = ctx;
    let scrollY = 1000;
    Object.defineProperty(window, "scrollY", { get: () => scrollY, configurable: true });
    window.scrollTo = vi.fn(({ top }) => { scrollY = top; });
    const column = document.createElement("div"); column.className = "container";
    const answer = document.createElement("div"); answer.className = "consensus-answer-body";
    const line = document.createElement("p"); answer.append(line); column.append(answer); document.body.append(column);
    // Wider, the lines above hold more words: the paragraph rises 180 px.
    line.getBoundingClientRect = () => {
      const top = (document.body.classList.contains("compare-wide") ? 120 : 300) - (scrollY - 1000);
      return { top, bottom: top + 20, height: 20 };
    };
    const toggle = document.getElementById("compareWidthToggle");
    toggle.click();
    expect(document.body.classList.contains("compare-wide")).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(window.localStorage.getItem("consensio.compareWide.v1")).toBe("1");
    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 820, behavior: "instant" }));
    expect(line.getBoundingClientRect().top).toBe(300);
    toggle.click();
    expect(document.body.classList.contains("compare-wide")).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(window.localStorage.getItem("consensio.compareWide.v1")).toBe("0");
    expect(line.getBoundingClientRect().top).toBe(300);
  });
});

describe("model answer reader", () => {
  it("keeps explicit tool evidence isolated across panels, bases, refresh and reset", () => {
    const ctx = boot(); ctx.project(run());
    const group = [1, 2].map(i => ({ key: `tool:${i}`, question: `Evidence question ${i}`, contextLabel: `Trade-off ${i}`, scopeLabel: 'Comparison focus',
      answers: [{ provider: 'OpenAI', label: `Frozen model ${i}`, text: `Independent answer ${i}`, status: 'complete', sources: [] }],
      contextGroup: () => group,
      renderPanel(kind) {
        const panel = ctx.document.createElement('div');
        panel.innerHTML = kind === 'differences' ? `<details class="diff-card"><summary><span class="diff-card-claim">Finding ${i}</span></summary><p>Evidence ${i}</p></details>` : `<p>Sources ${i}</p>`;
        return panel;
      }
    }));
    const trigger = ctx.document.getElementById('agentModeAnswersToggle');
    trigger.focus();
    ctx.reader.openContext(group[0], {section: 'differences', index: 0, trigger});
    expect(ctx.document.querySelector('#answerReaderInspector .diff-card').open).toBe(true);
    expect(ctx.document.getElementById('answerReaderInspector').textContent).toContain('Finding 1');
    const card = ctx.document.querySelector('#answerReaderInspector .diff-card');
    card.open = false; card.dispatchEvent(new ctx.window.Event('toggle'));
    ctx.reader.refreshContext(group[0]);
    expect(ctx.document.querySelector('#answerReaderInspector .diff-card').open).toBe(false);
    ctx.document.querySelector('#answerReaderSections [data-section="answers"]').click();
    expect(ctx.document.getElementById('answerReaderColumns').textContent).toContain('Independent answer 1');
    expect(ctx.document.getElementById('answerReaderColumns').textContent).not.toContain('GPT answer');
    const select = ctx.document.getElementById('answerReaderTurn');
    select.value = group[1].key; select.dispatchEvent(new ctx.window.Event('change'));
    // A tap on iOS may leave focus on the body during the tab change.
    ctx.document.activeElement.blur();
    ctx.document.querySelector('#answerReaderSections [data-section="sources"]').click();
    expect(ctx.document.getElementById('answerReaderInspector').textContent).toContain('Sources 2');
    select.focus();
    ctx.reader.refreshContext({...group[1], renderPanel() { const p = ctx.document.createElement('p'); p.textContent = 'Updated evidence'; return p; }});
    expect(ctx.document.getElementById('answerReaderInspector').textContent).toContain('Updated evidence');
    expect(ctx.document.activeElement).toBe(select);
    ctx.reader.close();
    expect(ctx.document.activeElement).toBe(trigger);
    ctx.reader.reset();
    expect(ctx.document.getElementById('modelAnswerReader').hidden).toBe(true);
  });
  it("keeps the differences panel to one open finding, without subtitle or question label", async () => {
    const ctx = boot(); ctx.project(run());
    const snapshot = { key: 'tool:calm', question: 'Which plan suits a team of five?', scopeLabel: 'Comparison focus',
      answers: [{ provider: 'OpenAI', label: 'GPT', text: 'Answer', status: 'complete', sources: [] }],
      contextGroup: () => [snapshot],
      renderPanel() {
        const panel = ctx.document.createElement('div');
        // Cards arrive ordered by severity; data-difference-index keeps the
        // index the inline markers use.
        panel.innerHTML = [2, 0, 1].map(i => `<details class="diff-card" data-difference-index="${i}"><summary>`
          + `<span class="diff-card-claim">Finding ${i}</span></summary><p>Evidence ${i}</p></details>`).join('');
        return panel;
      } };
    ctx.reader.openContext(snapshot, { section: 'differences', index: 0 });
    const cards = [...ctx.document.querySelectorAll('#answerReaderInspector .diff-card')];
    expect(cards.map(card => card.open)).toEqual([false, true, false]);
    expect(ctx.document.getElementById('answerReaderStatus').textContent).toBe('');
    expect(ctx.document.querySelector('.answer-reader-context-top').hidden).toBe(true);
    expect(ctx.document.querySelector('#answerReaderInspector').textContent).not.toMatch(/positions?\b/);
    const wait = () => new Promise(resolve => setTimeout(resolve, 0));
    await wait();
    cards[0].open = true; await wait();
    expect(cards.map(card => card.open)).toEqual([true, false, false]);
    cards[2].open = true; await wait();
    expect(cards.map(card => card.open)).toEqual([false, false, true]);
    ctx.reader.refreshContext(snapshot);
    expect([...ctx.document.querySelectorAll('#answerReaderInspector .diff-card')].map(card => card.open))
      .toEqual([false, false, true]);
  });
  it("opens the first section a context offers when asked for one it does not (answer check off)", () => {
    const ctx = boot(); ctx.project(run());
    const renderPanel = vi.fn(() => ctx.document.createElement('div'));
    const snapshot = { key: 'tool:off', question: 'Unchecked answer', sections: ['answers', 'sources'],
      answers: [{ provider: 'OpenAI', label: 'GPT', text: 'Independent answer', status: 'complete', sources: [] }],
      contextGroup: () => [snapshot], renderPanel };
    ctx.reader.openContext(snapshot, { section: 'differences' });
    expect(renderPanel).not.toHaveBeenCalledWith('differences');
    expect(ctx.document.getElementById('answerReaderInspector').hidden).toBe(true);
    expect(ctx.document.getElementById('answerReaderColumns').textContent).toContain('Independent answer');
    expect(ctx.document.querySelector('#answerReaderSections [data-section="differences"]').hidden).toBe(true);
  });
  it("names a section the way its context does and goes back to the usual names after it (Agent audit)", () => {
    const ctx = boot(); ctx.project(run());
    const notes = { key: 'agent-audit:h', question: 'Reviewed answer', answers: [], sections: ['differences', 'sources'],
      labels: { differences: 'Notes' }, contextGroup: () => [notes],
      renderPanel: kind => Object.assign(ctx.document.createElement('div'), { textContent: `${kind} panel` }) };
    ctx.reader.openContext(notes, { section: 'differences' });
    const button = section => ctx.document.querySelector(`#answerReaderSections [data-section="${section}"]`);
    expect(ctx.document.getElementById('answerReaderTitle').textContent).toBe('Notes');
    expect(button('differences').textContent).toBe('Notes');
    expect(button('answers').hidden).toBe(true);
    expect(ctx.document.getElementById('answerReaderInspector').textContent).toContain('differences panel');
    const other = { key: 'tool:plain', question: 'Compared answer', answers: [], contextGroup: () => [other],
      renderPanel: () => ctx.document.createElement('div') };
    ctx.reader.openContext(other, { section: 'differences' });
    expect(ctx.document.getElementById('answerReaderTitle').textContent).toBe('Differences');
    expect(button('differences').textContent).toBe('Differences');
  });
  // The question line is the reader's words.
  it("shows the question as asked on a German page, the tabs in German", async () => {
    const ctx = boot({ german: true }); ctx.project(run());
    const context = { key: 'tool:de', question: ENGLISH_QUESTION, answers: [], sections: ['differences', 'sources'],
      contextGroup: () => [context], renderPanel: () => ctx.document.createElement('div') };
    ctx.reader.openContext(context, { section: 'differences' });
    await settleGerman(ctx.window);
    const summary = ctx.document.querySelector('#answerReaderQuestion summary');
    expect(summary.textContent).toBe(ENGLISH_QUESTION);
    expect(ctx.document.querySelector('#answerReaderSections [data-section="sources"]').textContent).toBe('Quellen');
  });
  it("keeps every finding folded when no marker picks one", () => {
    const ctx = boot(); ctx.project(run());
    const snapshot = { key: 'tool:first', question: 'Which plan?', answers: [], contextGroup: () => [snapshot],
      renderPanel() {
        const panel = ctx.document.createElement('div');
        panel.innerHTML = [2, 0, 1].map(i => `<details class="diff-card" data-difference-index="${i}"><summary>`
          + `<span class="diff-card-claim">Finding ${i}</span></summary><p>Evidence ${i}</p></details>`).join('');
        return panel;
      } };
    ctx.reader.openContext(snapshot, { section: 'differences' });
    // The differences always start folded, the weightiest first.
    expect([...ctx.document.querySelectorAll('#answerReaderInspector .diff-card')].map(card => card.open))
      .toEqual([false, false, false]);
  });
  it("previews selected models without creating an answer or a loading state", () => {
    const ctx = boot();
    ctx.document.body.classList.add('is-hero');
    const models = [{ pref: { key: 'OpenAI' }, model: 'Chosen GPT' },
      { pref: { key: 'Gemini' }, model: 'Chosen Gemini' }];
    const sized = ctx.window.App.sizeQuestionInput = vi.fn();
    ctx.reader.syncPreview(false, models);
    expect(ctx.document.body.classList.contains('is-hero')).toBe(false);
    expect(sized).toHaveBeenCalledTimes(1); // the field is lower in this layout
    expect(ctx.document.querySelectorAll('.is-preview .answer-reader-answer')).toHaveLength(2);
    expect([...ctx.document.querySelectorAll('.is-preview h3')].map(h => h.textContent)).toEqual(['Chosen GPT', 'Chosen Gemini']);
    expect(ctx.document.querySelector('.is-preview .answer-reader-body')).toBeNull();
    expect(ctx.document.querySelectorAll('[aria-busy="true"], .skeleton')).toHaveLength(0);
    expect(ctx.reader.directSummary()).toBeNull();
    ctx.reader.syncPreview(false, []);
    expect(ctx.document.querySelectorAll('.answer-reader-answer')).toHaveLength(0);
    expect(ctx.document.getElementById('answerReaderPreviewDescription').textContent).toContain('Choose at least one model');
    ctx.reader.syncPreview(true, models);
    expect(ctx.document.body.classList.contains('is-hero')).toBe(true);
    expect(ctx.document.getElementById('modelAnswerReader').hidden).toBe(true);
  });

  it("replaces the preview with a real run and protects its frozen answers from mode changes", () => {
    const ctx = boot();
    ctx.document.body.classList.add('is-hero');
    ctx.reader.syncPreview(false, [{ pref: { key: 'OpenAI' }, model: 'Preview GPT' }]);
    const state = run(); state.config.agentMode = false;
    ctx.project(state);
    ctx.reader.syncPreview(true, []);
    expect(ctx.document.body.classList.contains('direct-comparison-preview')).toBe(false);
    expect(ctx.document.querySelector('.is-preview')).toBeNull();
    expect(ctx.document.getElementById('answerReaderColumns').textContent).toContain('GPT answer r1');
    expect(ctx.reader.directSummary()).toBe('1 of 2 ready');
    expect(ctx.reader.directCounts()).toEqual({ ready: 1, total: 2, unavailable: 0 });
  });

  it.each([false, true])("replaces waiting skeletons on first text and terminal states (agent=%s)", agentMode => {
    const ctx = boot();
    const state = run("loading", { modelResults: { OpenAI: {status: "pending"}, Anthropic: {status: "reasoning"} } });
    state.config.agentMode = agentMode;
    ctx.project(state);
    if (agentMode) ctx.reader.openLive("OpenAI");
    const body = () => ctx.document.querySelector('.answer-reader-body[data-provider="OpenAI"]');
    expect(body().hidden).toBe(false);
    expect(body().getAttribute("aria-busy")).toBe("true");
    expect(body().querySelector(".answer-skeleton")).not.toBeNull();
    state.modelResults.OpenAI = {status: "streaming", text: "First words"}; ctx.project(state);
    expect(body().textContent).toBe("First words");
    expect(body().hasAttribute("aria-busy")).toBe(false);
    expect(body().querySelector(".skeleton")).toBeNull();
    for (const status of ["error", "canceled", "skipped"]) {
      state.modelResults.OpenAI = {status}; ctx.project(state);
      expect(body().querySelector(".skeleton")).toBeNull();
      expect(body().textContent).toMatch(/could not answer|stopped|skipped/);
    }
  });
  it("moves direct readiness to the composer and retains the normal reader heading", () => {
    const ctx = boot();
    const state = run(); state.config.agentMode = false;
    ctx.project(state);
    expect(ctx.reader.directSummary()).toBe('1 of 2 ready');
    expect(ctx.document.querySelector('.answer-reader-header').hidden).toBe(true);
    expect(ctx.document.getElementById('answerReaderMode').hidden).toBe(true);
    state.modelResults.Anthropic.status = 'error'; ctx.project(state);
    expect(ctx.reader.directSummary()).toBe('1 of 2 ready · 1 unavailable');
    ctx.project(run('agent')); ctx.reader.openLive();
    expect(ctx.reader.directSummary()).toBeNull();
    expect(ctx.document.querySelector('.answer-reader-header').hidden).toBe(false);
    ctx.reader.reset();
    expect(ctx.reader.directSummary()).toBeNull();
  });
  it("keeps the caret in the question while the composer moves under the answers and back", () => {
    const ctx = boot({ composer: '<section class="input-section"><textarea id="questionInput">A question from a link</textarea></section>' });
    const { document } = ctx;
    const field = document.getElementById("questionInput");
    field.focus();
    field.setSelectionRange(5, 5);
    const state = run(); state.config.agentMode = false;
    ctx.project(state);
    expect(document.querySelector(".response-section").nextElementSibling).toBe(field.parentNode);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(5);
    ctx.reader.reset();
    expect(document.querySelector(".response-section").nextElementSibling).not.toBe(field.parentNode);
    expect(document.activeElement).toBe(field);
    // Nobody was typing: the move leaves the focus alone.
    field.blur();
    ctx.project(state);
    expect(document.activeElement).toBe(document.body);
  });
  it("keeps saved model versions independent of current model choices", () => {
    const ctx = boot();
    ctx.project(run());
    ctx.reader.showDirectBookmark({ id: 'saved', query: 'Earlier question',
      responses: {OpenAI: 'Earlier answer'}, model_labels: {OpenAI: 'GPT saved version'} });
    expect(ctx.document.querySelector('.answer-reader-caption').textContent).toBe('GPT saved version');
  });

  it.each([undefined, 'OpenAI', 'Model not recorded'])("omits unknown legacy version %s without inventing one", label => {
    const ctx = boot();
    ctx.project(run());
    ctx.reader.showDirectBookmark({ id: 'legacy', query: 'Earlier question',
      responses: {OpenAI: 'Earlier answer'}, model_labels: {OpenAI: label} });
    expect(ctx.document.querySelector('.answer-reader-caption').hidden).toBe(true);
    expect(ctx.document.querySelector('.answer-reader-answer h3').textContent).toBe('ChatGPT');
    expect(ctx.document.querySelector('.answer-reader-body').textContent).toBe('Earlier answer');
  });

  it("uses the frozen model ID if a live run has no display label", () => {
    const ctx = boot(); const state = run(); state.config.agentMode = false;
    Object.assign(state.config.providers[0], {modelLabel: '', modelId: 'openai/gpt-saved'});
    ctx.project(state);
    expect(ctx.document.querySelector('.answer-reader-caption').textContent).toBe('openai/gpt-saved');
  });

  it("shows only the selected original and updates streaming text without changing selection or scroll", () => {
    const ctx = boot(); const state = run(); ctx.project(state);
    ctx.reader.openLive("Claude");
    expect(ctx.document.querySelector(".answer-reader-body").textContent).toBe("Claude answer r1");
    const scroll = ctx.document.getElementById("answerReaderScroll"); scroll.scrollTop = 123;
    state.modelResults.Anthropic.text += " continued"; ctx.project(state);
    expect(ctx.document.querySelectorAll(".answer-reader-answer")).toHaveLength(1);
    expect(ctx.document.querySelector(".answer-reader-body").textContent).toContain("continued");
    expect(scroll.scrollTop).toBe(123);
    ctx.document.querySelector('#answerReaderModels [data-provider="OpenAI"]').click();
    scroll.scrollTop = 47;
    ctx.document.querySelector('#answerReaderModels [data-provider="Anthropic"]').click();
    expect(scroll.scrollTop).toBe(123);
  });

  it("keeps an archived question and its own sources selected when a later turn streams", () => {
    const ctx = boot(); const saved = archive(ctx); const state = run(); ctx.project(state);
    saved.button.click();
    ctx.project(run("r2"));
    expect(ctx.document.querySelector(".answer-reader-dialog").open).toBe(true);
    expect(ctx.document.querySelector(".answer-reader-body").textContent).toBe("Saved GPT t1");
    expect(ctx.document.querySelector(".answer-reader-sources a").href).toBe("https://example.com/saved");
    expect(ctx.document.getElementById("answerReaderTurn").value).toBe("turn:t1");
  });

  it("keeps a completed live answer pinned when it moves into the conversation history", () => {
    const ctx = boot(); const state = run(); state.consensus.completedTurn = {turn_id: "t1"}; ctx.project(state);
    ctx.reader.openLive("OpenAI");
    const saved = archive(ctx); saved.turn.question = state.question;
    ctx.project(run("r2"));
    expect(ctx.document.querySelector(".answer-reader-dialog").open).toBe(true);
    expect(ctx.document.getElementById("answerReaderTurn").value).toBe("turn:t1");
    expect(ctx.document.querySelector(".answer-reader-body").textContent).toBe("Saved GPT t1");
  });

  it("closes when switching to an unrelated run and on logout/reset", () => {
    const ctx = boot(); ctx.project(run()); ctx.reader.openLive(); ctx.project(run("unrelated"));
    expect(ctx.document.querySelector(".answer-reader-dialog").open).toBe(false);
    ctx.reader.openLive(); ctx.reader.reset();
    expect(ctx.document.getElementById("modelAnswerReader").hidden).toBe(true);
    expect(ctx.document.body.classList.contains("answer-reader-docked")).toBe(false);
  });

  it("preserves an untouched direct answer while another model streams", () => {
    const ctx = boot(); const state = run(); state.config.agentMode = false; ctx.project(state);
    const first = ctx.document.querySelector('.answer-reader-answer');
    // A Compare answer ends in the row of an Agent answer: Sources opens its list.
    const sources = first.querySelector('.answer-reader-evidence [data-section="sources"]');
    sources.click();
    expect(sources.getAttribute('aria-expanded')).toBe('true');
    expect(first.querySelector('[data-section="copy"]').textContent).toBe('Copy');
    state.modelResults.Anthropic.text += ' continued'; ctx.project(state);
    expect(ctx.document.querySelector('.answer-reader-answer')).toBe(first);
    expect(first.querySelector('.answer-reader-sources.is-listed').hidden).toBe(false);
    expect(ctx.document.querySelector('.answer-reader-body[data-provider="Anthropic"]').textContent).toContain('continued');
  });

  it("shows an SVG a model is still writing as its quiet field and grows it in place", async () => {
    const ctx = boot({ markdown: true });
    const writes = [];
    Object.defineProperty(ctx.window.navigator, "clipboard", { value: { writeText: async text => { writes.push(text); } } });
    const opened = 'Here it is:\n\n```svg\n<svg viewBox="0 0 400 200">\n  <rect width="4"/>';
    const state = run();
    state.config.agentMode = false;
    state.modelResults.Anthropic = { text: opened, status: "streaming" };
    ctx.project(state);
    const body = () => ctx.document.querySelector('.answer-reader-body[data-provider="Anthropic"]');
    const article = body().closest(".answer-reader-answer");
    const field = body().querySelector(".md-diagram[data-open]");
    // diagram.css hides the code of a pending place and draws the field.
    expect(field?.classList.contains("is-pending")).toBe(true);

    state.modelResults.Anthropic.text += '\n  <circle r="2"/>'; ctx.project(state);
    // The same pane and field grow: the light keeps passing instead of starting over.
    expect(body().closest(".answer-reader-answer")).toBe(article);
    expect(body().querySelector(".md-diagram[data-open]")).toBe(field);
    expect(field.classList.contains("is-pending")).toBe(true);
    article.querySelector('[data-section="copy"]').click();
    await Promise.resolve();
    expect(writes).toEqual([state.modelResults.Anthropic.text]);

    const answer = `${state.modelResults.Anthropic.text}\n</svg>\n\`\`\`\n\nAfter the picture.`;
    state.modelResults.Anthropic = { text: answer, status: "complete", sources: [] }; ctx.project(state);
    expect(body().querySelector(".md-diagram[data-open], .is-pending")).toBeNull();
    expect(body().querySelector(".md-diagram[data-diagram]")).not.toBeNull();
    expect(body().textContent).toContain("After the picture.");
  });

  it("keeps the first pane of \"Compare two\" while the second model streams", () => {
    const ctx = boot(); const state = run(); ctx.project(state); ctx.reader.openLive();
    ctx.document.getElementById("answerReaderCompare").click();
    const panes = () => [...ctx.document.querySelectorAll('.answer-reader-answer')];
    expect(panes()).toHaveLength(2);
    const [first, second] = panes();
    state.modelResults.Anthropic.text += ' continued'; ctx.project(state);
    expect(panes()[0]).toBe(first);
    expect(panes()[1]).not.toBe(second);
    expect(ctx.document.querySelector('.answer-reader-body[data-provider="Anthropic"]').textContent).toContain('continued');
  });

  it("shows every direct answer inline including failed models", () => {
    const ctx = boot(); const state = run(); state.config.agentMode = false;
    state.modelResults.Anthropic = {status: "error", error: "Model timed out"}; ctx.project(state);
    expect(ctx.document.querySelector(".response-section > #modelAnswerReader")).not.toBeNull();
    expect(ctx.document.querySelector(".answer-reader-dialog").open).toBe(false);
    expect(ctx.document.querySelectorAll('.answer-reader-answer')).toHaveLength(2);
    expect(ctx.document.querySelector('.answer-reader-body[data-provider="Anthropic"]').textContent).toBe("Model timed out");
    expect(ctx.document.getElementById("answerReaderStatus").textContent).toContain("1 unavailable");
  });

  it("compares two distinct models and switches between them on phones", () => {
    const ctx = boot({desktop: false}); ctx.project(run()); ctx.reader.openLive();
    ctx.document.getElementById("answerReaderCompare").click();
    expect(ctx.document.querySelector(".answer-reader-dialog").dataset.modal).toBe("true");
    expect(ctx.document.getElementById("answerReaderMobile").hidden).toBe(false);
    const a = ctx.document.getElementById("answerReaderA"); const b = ctx.document.getElementById("answerReaderB");
    b.value = a.value; b.dispatchEvent(new ctx.window.Event("change"));
    expect(a.value).not.toBe(b.value);
    ctx.document.getElementById("answerReaderSideB").click();
    expect(ctx.document.getElementById("answerReaderColumns").dataset.mobileSide).toBe("b");
    expect(ctx.document.querySelectorAll(".answer-reader-answer")).toHaveLength(2);
  });

  it("uses actual reader width for tablets with a sidebar", () => {
    const ctx = boot(); ctx.project(run());
    Object.defineProperty(ctx.document.getElementById("modelAnswerReader"), "clientWidth", {value: 620});
    ctx.reader.openLive(); ctx.document.getElementById("answerReaderCompare").click();
    expect(ctx.document.getElementById("answerReaderMobile").hidden).toBe(false);
    expect(ctx.document.getElementById("answerReaderColumns").classList.contains("is-narrow")).toBe(true);
  });

  it("uses one compact model picker on phones instead of a tall stack of model tabs", () => {
    const ctx = boot({desktop: false}); ctx.project(run()); ctx.reader.openLive();
    expect(ctx.document.getElementById("answerReaderModels").hidden).toBe(true);
    expect(ctx.document.getElementById("answerReaderSingle").hidden).toBe(false);
    const model = ctx.document.getElementById("answerReaderModel");
    model.value = "Anthropic"; model.dispatchEvent(new ctx.window.Event("change"));
    expect(ctx.document.querySelector(".answer-reader-body").textContent).toBe("Claude answer r1");
  });

  it("closes the phone model picker after choosing a different model", () => {
    const ctx = boot({desktop: false}); ctx.project(run()); ctx.reader.openLive();
    const trigger = ctx.document.getElementById("answerReaderModelPicker");
    const menu = ctx.document.getElementById("answerReaderModelOptions");
    trigger.click();
    expect(menu.hidden).toBe(false);
    const other = [...menu.children].find(item => item.getAttribute("aria-selected") !== "true");
    other.click();
    // The tapped item is detached by the re-render; the surrounding <label>
    // must not re-activate the trigger and reopen the menu.
    expect(menu.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(ctx.document.getElementById("answerReaderModel").value).toBe(other.dataset.value);
  });

  it("opens claim links in the correct archived model and restores focus on close", () => {
    const ctx = boot({desktop: false}); const saved = archive(ctx); ctx.project(run());
    expect(ctx.reader.canOpenStored(saved.node, "Claude")).toBe(true);
    ctx.reader.openStored(saved.node, "Claude", "Saved Claude");
    expect(ctx.document.querySelector(".answer-reader-body").textContent).toBe("Saved Claude t1");
    expect(ctx.document.querySelector(".quote-flash-block")).not.toBeNull();
    ctx.document.getElementById("answerReaderClose").click();
    expect(ctx.document.activeElement).toBe(saved.button);
  });

  it("shows partial and cut-off answers with their text, a small mark and one visible reason", () => {
    const ctx = boot(); ctx.project(run());
    const context = { key: 'tool:partial', question: 'Evidence question', renderPanel: () => ctx.document.createElement('div'), answers: [
      { provider: 'OpenAI', label: 'GPT', text: 'Whole answer', status: 'complete', badge: 'Cut off', note: 'Its end is missing.', sources: [] },
      { provider: 'Anthropic', label: 'Claude', text: 'First half', status: 'incomplete', error: 'Stopped before it finished.', sources: [] }] };
    ctx.reader.openContext(context, { section: 'answers', model: 'Anthropic' });
    const pane = ctx.document.querySelector('.answer-reader-answer');
    expect(pane.querySelector('.answer-reader-state').hidden).toBe(false);
    expect(pane.querySelector('.answer-reader-state').textContent).toBe('Incomplete');
    expect(pane.querySelector('.answer-reader-note').textContent).toBe('Stopped before it finished.');
    expect(pane.querySelector('.answer-reader-body').textContent).toBe('First half');
    expect(pane.querySelector('.answer-reader-answer-actions button').disabled).toBe(false);
    expect(ctx.document.getElementById('answerReaderStatus').textContent).toBe('1 of 2 ready · 1 incomplete');
    ctx.reader.openContext(context, { section: 'answers', model: 'OpenAI' });
    const cut = ctx.document.querySelector('.answer-reader-answer');
    expect(cut.querySelector('.answer-reader-state').textContent).toBe('Cut off');
    expect(cut.querySelector('.answer-reader-note').textContent).toBe('Its end is missing.');
  });
  it("renders model names as text and never creates unsafe source links", () => {
    const ctx = boot(); const state = run(); state.config.providers[0].modelLabel = '<img src=x onerror="alert(1)">';
    state.modelResults.OpenAI.sources = [{url: "javascript:alert(1)", title: "Bad link"}]; ctx.project(state); ctx.reader.openLive();
    expect(ctx.document.querySelector("#modelAnswerReader img")).toBeNull();
    expect(ctx.document.querySelector(".answer-reader-sources a")).toBeNull();
  });
});
