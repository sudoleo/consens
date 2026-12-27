window.App.state.set("spinnerHTML", `
  <span class="thinking-wrap" role="status" aria-live="polite" aria-busy="true">
    <span class="thinking typing-indicator" data-text="Typing" aria-label="Typing">Typing<span class="typing-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span></span>
  </span>
`, "runUi");
if (!Array.isArray(window.currentEvidenceSources)) {
  window.App.state.set("currentEvidenceSources", [], "evidence");
}

// Both model comparisons and reviewer notes are examples. They never
// submit the visitor's prompt or request a model response.
// A German page shows the scenario in German: every text of it through the
// dictionary (docs/i18n.md), markup through i18n.js's own rules. Anchors and
// quoted words are entries of their own, each a passage of the German
// answer, so the marks still find their place. Names and numbers have no
// entry and stay. Values the app reads are no text and stay English: a
// note of kind "falsch" is none, and its red mark would be gone.
const DEMO_VALUE_FIELDS = new Set(["kind", "model", "models", "provider"]);
function demoInPageLanguage(value) {
  const t = window.App?.t;
  if (window.App?.lang !== "de" || !t) return value;
  const markup = text => {
    const holder = document.createElement("div");
    holder.innerHTML = text;
    window.App.i18n?.translate?.(holder);
    return holder.innerHTML;
  };
  const walk = item => {
    if (typeof item === "string") {
      if (/<[a-z][^>]*>/i.test(item)) return markup(item);
      return item.split("\n\n").map(part => t(part)).join("\n\n");
    }
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, entry]) =>
      [key, DEMO_VALUE_FIELDS.has(key) ? entry : walk(entry)]));
    return item;
  };
  return walk(value);
}

// The question, then the details pasted under it: each a sentence of the
// dictionary of its own, as demoInPageLanguage looks them up.
const DEMO_SCENARIO_PROMPT = demoInPageLanguage([
  "Should we buy the flat we rent, or keep renting and invest the difference?",
  "Leipzig, 82 m², built 1994. Our landlord offers it to us for €310,000, no agent. Rent is €925 cold. Equity €70,000, the bank offers 3.6% fixed for 15 years with 2% repayment. We plan to stay 12 years."
].join("\n\n"));

// Die Eckdaten werden nicht getippt, sondern eingefuegt, so wie man sie aus
// einer Notiz oder dem Angebot der Bank uebernimmt.
const DEMO_TYPED_QUESTION = DEMO_SCENARIO_PROMPT.split("\n")[0];

// The two reviewers' viewpoints first: whichever two families Daily has,
// they take these two, and the notes stay with them (buildDemoDataForModels).
const DEMO_MODELS = ["Anthropic", "DeepSeek", "OpenAI", "Gemini", "Mistral", "Grok"];

const DEMO_DATA = demoInPageLanguage({
  delays: { Anthropic: 1400, DeepSeek: 2500, OpenAI: 2900, Gemini: 3600, Mistral: 4300, Grok: 5000 },
  responses: {
    Anthropic:
`<div class="ai-block">
  <p>If the 12 years are firm, buying is likely the better deal, but not by much, and not for the reason most people think.</p>
  <h4>Why it can work</h4>
  <ul>
    <li>Every repayment is money you keep. Rent is gone, and it tends to rise.</li>
    <li>Buying from your landlord saves the agent’s fee and the move, and you already know the flat and the building.</li>
  </ul>
  <h4>Why it is closer than it looks</h4>
  <ul>
    <li>Tax, notary and land registry are gone the day you sign. The flat needs years just to earn them back.</li>
    <li>You carry the repairs. Ask for the owners’ association’s last three statements and the size of its repair reserve before you agree a price.</li>
  </ul>
  <p>Work out the year in which buying pulls ahead. If it is well before your 12, buy; if it is close, the money does not decide it.</p>
</div>`,

    DeepSeek:
`<div class="ai-block">
  <p>Renting and investing the difference is the more flexible choice, and over 12 years it is often just as good.</p>
  <h4>What speaks for renting</h4>
  <ul>
    <li>Plans change: a job, a child, a separation. Selling within a few years usually costs you the purchase costs and more.</li>
    <li>€70,000 in one flat is a bet on one building in one city. Invested broadly, the same money carries less risk.</li>
    <li>A tenant never pays for a new roof or a new heating system.</li>
  </ul>
  <h4>What it takes</h4>
  <ul>
    <li>Investing the difference every month, for 12 years. A loan makes you save; a savings plan does not.</li>
    <li>A rent that does not run away from you.</li>
  </ul>
  <p>If you are not sure you will really stay 12 years, I would keep renting.</p>
</div>`,

    OpenAI:
`<div class="ai-block">
  <p>The useful question is not whether to buy or rent, but from which year buying pulls ahead. Compare that year with your 12.</p>
  <h4>How to work it out</h4>
  <ul>
    <li>Let both households spend the same each month: the owners pay the loan and the upkeep, the tenants pay rent and invest the rest.</li>
    <li>Each year, compare what the owners own, the flat minus the loan, with what the tenants have saved.</li>
    <li>The owners start behind by the purchase costs; the repayments and the rising rent close the gap.</li>
  </ul>
  <h4>What moves the result most</h4>
  <ul>
    <li>How fast the flat gains in value, and what the savings earn.</li>
    <li>The rate once the fixed period ends.</li>
  </ul>
  <p>Run it with cautious numbers too. If buying only wins with optimistic ones, it does not really win.</p>
</div>`,

    Gemini:
`<div class="ai-block">
  <p>Look at the building and the price before you look at the calculation.</p>
  <ul>
    <li><b>The price</b>: €310,000 is about 28 years of your rent. Above 25 counts as expensive, and that favours renting.</li>
    <li><b>The building</b>: from 1994, it is reaching the age of a new roof, new windows or a new heating system. Ask whether the owners’ association has planned any of it.</li>
    <li><b>The reserve</b>: a small repair reserve today means a special levy later, on top of your monthly payment.</li>
    <li><b>The minutes</b>: read the last three years of owners’ meetings. Disputes and postponed repairs are in there.</li>
    <li><b>Your position</b>: as the sitting tenant you are the easiest buyer your landlord will find. That is worth a lower price.</li>
  </ul>
  <p>If the building is in good shape and the price comes down, buying is a reasonable bet for 12 years.</p>
</div>`,

    Mistral:
`<div class="ai-block">
  <p>Work through it in this order.</p>
  <ol>
    <li>Get the owners’ association’s statements, minutes and repair reserve. They decide what owning really costs.</li>
    <li>Negotiate: as the sitting tenant you save your landlord the agent and the search.</li>
    <li>Calculate year by year what each path leaves you with, including the purchase costs on the first day.</li>
    <li>Find the year in which buying pulls ahead, and compare it with how long you will really stay.</li>
    <li>Ask the bank how much will still be owed after the 15 years, and what a higher rate would cost you then.</li>
  </ol>
  <p>Only buy if it still works with cautious numbers.</p>
</div>`,

    Grok:
`<div class="ai-block">
  <p>Plain take: over 12 years the money is close to a coin toss, so decide on what the money does not show.</p>
  <ul>
    <li>Buying wins if you stay, the flat holds its value and the rate after 15 years is kind to you.</li>
    <li>Renting wins if you really invest the difference and might move sooner than you think.</li>
    <li>A landlord who sells is a signal. Find out why, and what the building needs soon.</li>
    <li>Do not stretch for it: the monthly payment should still feel easy in a bad year.</li>
  </ul>
  <p>If you both would rather own than invest, that is a fine reason to buy. Just know it is a preference, not a sure profit.</p>
</div>`
  },
  // The tax assumption and its consequence are one edit. Accepting just
  // the tax would leave the wrong decision in the very next words.
  answer:
`<div class="ai-answer">
  <p>At 3.5% property transfer tax, buying comes out about €9,200 ahead after 12 years.</p>
  <p>I assumed the flat gains 1.5% a year. I used a 3.6% mortgage rate throughout.</p>
</div>`,
  corrected: "At 5.5% property transfer tax, renting comes out about €745 ahead after 12 years.",
  notes: [
    {
      model: "Anthropic",
      kind: "wrong",
      anchor: "At 3.5% property transfer tax, buying comes out about €9,200 ahead after 12 years.",
      target: "3.5% property transfer tax",
      note: "Saxony charges 5.5%, not 3.5%. On a €310,000 flat that adds €6,200 to the purchase costs."
    },
    {
      model: "DeepSeek",
      kind: "doubtful",
      anchor: "I assumed the flat gains 1.5% a year.",
      target: "1.5% a year",
      note: "The result depends on local prices. With the corrected tax and only 1% annual growth, buying would pull ahead in year 26."
    },
    {
      model: "Anthropic",
      kind: "incomplete",
      anchor: "I used a 3.6% mortgage rate throughout.",
      target: "3.6% mortgage rate throughout",
      note: "The bank guarantees that rate for 15 years. With the corrected tax, about €161,000 would still need refinancing then."
    }
  ]
});

// Six authored viewpoints are instantiated for the configured Daily families.
// Keep every answer and reviewer's note attached to the same viewpoint if an
// admin changes a preset family (for example Claude -> Kimi). These are
// local demo fixtures.
function buildDemoDataForModels(models) {
  // Fill the viewpoints with notes first, even when a selected family
  // already has a later viewpoint. Keep the mapping one-to-one.
  const active = DEMO_MODELS.slice(0, models.length);
  const replacements = models.filter(model => !active.includes(model));
  const order = active.map(model => models.includes(model) ? model : replacements.shift());
  order.push(...DEMO_MODELS.filter(model => !models.includes(model)));
  const mapping = Object.fromEntries(DEMO_MODELS.map((model, index) => [model, order[index]]));
  function remap(value) {
    if (typeof value === 'string') return mapping[value] || value;
    if (Array.isArray(value)) return value.map(remap);
    if (value && typeof value === 'object') return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [mapping[key] || key, remap(item)]));
    return value;
  }
  return remap(DEMO_DATA);
}
let activeDemoData = DEMO_DATA;
let activeDemoModels = DEMO_MODELS;

/* === DEMO: Timing & Typing Configuration =============================== */
const DEMO_PHASES = {
  preType: true,
  order: ["Anthropic", "DeepSeek", "OpenAI", "Gemini", "Mistral", "Grok"],
  // Obergrenze fuer die getippte Frage (ohne die eingefuegten Eckdaten).
  typeChars: 140,
  typeSpeed: 30,
  gapBetweenModels: 540,
  pauseAfterTypingAll: 500
};

const DEMO_DELAY_BOOST_MS = 1800;

Object.keys(activeDemoData.delays).forEach(key => {
  activeDemoData.delays[key] = (activeDemoData.delays[key] || 1500) + DEMO_DELAY_BOOST_MS;
});

const MODEL_TO_BOX = {
  OpenAI: "openaiResponse",
  Mistral: "mistralResponse",
  Anthropic: "claudeResponse",
  Gemini: "geminiResponse",
  DeepSeek: "deepseekResponse",
  Grok: "grokResponse"
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Staffel-Startzeiten + Tempo für das Token-Streaming der Demo-Antworten.
const DEMO_STREAM_STARTS = { Anthropic: 500, DeepSeek: 1150, OpenAI: 1800, Gemini: 2450, Mistral: 3100, Grok: 3750 };
const DEMO_RESPONSE_STREAM = { wordsPerTick: 2, tickMs: 55 };

// Läuft hoch, sobald ein neuer Demo-Durchlauf startet, damit alte
// Streaming-Timer aus einem vorherigen Lauf sauber abbrechen.
let demoRunId = 0;
// A new chat can cancel playback before the answer panel even exists.
let playingDemo = 0;
const demoPlaying = () => playingDemo !== 0 && playingDemo === demoRunId;

// Zerlegt eine HTML-Antwort in Tokens: Tags bleiben ganz, Text wird in
// Wörter/Whitespace gesplittet, damit beim schrittweisen Aufbau nie ein
// halbes Tag im DOM landet.
function tokenizeForStream(html) {
  const tokens = [];
  const re = /<[^>]+>|[^<]+/g;
  let match;
  while ((match = re.exec(html))) {
    const part = match[0];
    if (part[0] === "<") {
      tokens.push(part);
    } else {
      const pieces = part.match(/\s+|[^\s]+/g) || [];
      for (const piece of pieces) tokens.push(piece);
    }
  }
  return tokens;
}

// Convert authored demo fragments into the same Markdown payload as a real
// model. Raw spinner/HTML markup must never become an answer in the reader.
function demoResponseMarkdown(html) {
  const fragment = document.createElement('div');
  fragment.innerHTML = html;
  function read(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim() ? node.textContent.replace(/\s+/g, ' ') : '';
    const text = Array.from(node.childNodes).map(read).join('');
    const tag = node.tagName?.toLowerCase();
    if (/^h[1-6]$/.test(tag || '')) return `\n\n${'#'.repeat(Number(tag[1]))} ${text.trim()}\n\n`;
    // A picture the agent shared, placed in its text (markdown-stream.js).
    if (tag === 'figure') return `\n\n![${text.trim()}](picture:${node.getAttribute('data-picture')})\n\n`;
    if (tag === 'li') {
      const marker = node.parentElement?.tagName === 'OL'
        ? `${Array.from(node.parentElement.children).indexOf(node) + 1}.` : '-';
      return `${marker} ${text.trim()}\n`;
    }
    if (['p', 'ul', 'ol', 'div'].includes(tag)) return `\n\n${text.trim()}\n\n`;
    if (tag === 'br') return '\n';
    if (tag === 'b' || tag === 'strong') return `**${text}**`;
    if (tag === 'em' || tag === 'i') return `*${text}*`;
    return text;
  }
  return read(fragment).replace(/\n{3,}/g, '\n\n').trim();
}

// Baut die Antwort wortweise auf – wie ein echter Streaming-Response.
// Tags zählen nicht gegen das Wort-Budget, der Browser schließt offene
// Tags beim Zuweisen von innerHTML automatisch, daher bleibt das Markup gültig.
function streamDemoInto(outputEl, html, runId, opts = {}) {
  return new Promise(resolve => {
    // A box whose turn comes after the demo ended may hold a real answer.
    if (!outputEl || runId !== demoRunId) { resolve(); return; }
    const wordsPerTick = opts.wordsPerTick || 3;
    const tickMs = opts.tickMs || 38;
    const tokens = tokenizeForStream(html || "");
    let index = 0;
    let acc = "";
    outputEl.innerHTML = "";
    outputEl.classList.add("is-streaming");

    const finish = () => {
      outputEl.classList.remove("is-streaming");
      resolve();
    };

    const tick = () => {
      if (runId !== demoRunId) { finish(); return; }
      let added = 0;
      while (index < tokens.length && added < wordsPerTick) {
        const token = tokens[index++];
        acc += token;
        if (token[0] !== "<" && token.trim()) added++;
      }
      outputEl.innerHTML = acc;
      const box = outputEl.closest('.response-box');
      if (box) {
        box.dataset.responseState = 'streaming';
        box.dataset.consensusAnswer = demoResponseMarkdown(acc);
      }
      if (typeof outputEl.scrollTop === "number") outputEl.scrollTop = outputEl.scrollHeight;
      if (index < tokens.length) {
        setTimeout(tick, tickMs);
      } else {
        finish();
      }
    };

    tick();
  });
}

function getDemoStorage() {
  try {
    return window.localStorage || null;
  } catch (e) {
    return null;
  }
}

function showPostDemoLoginPrompt() {
  const prompt = document.getElementById("postDemoLoginPrompt");
  if (!prompt || window.auth?.currentUser) return;

  prompt.hidden = false;
  prompt.classList.remove("is-visible");
  requestAnimationFrame(() => prompt.classList.add("is-visible"));
  window.trackAppEvent?.("app_demo_login_prompt_shown");
}

function shouldAvoidDemoInputFocus() {
  return window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches ||
    window.matchMedia?.("(max-width: 768px)")?.matches;
}

// New chat keeps the reader's draft. Only the demo's own unfinished
// keystrokes may be removed when playback is interrupted.
let demoInput = "";
function showDemoInput(input, text) {
  demoInput = text;
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function clearDemoInput() {
  const input = document.getElementById("questionInput");
  if (demoInput && input?.value === demoInput) showDemoInput(input, "");
  demoInput = "";
}

async function typeIntoInput(inputEl, text, speed = 14, options = {}) {
  if (!inputEl) return;
  const allowFocus = options.allowFocus ?? !shouldAvoidDemoInputFocus();
  if (allowFocus) {
    inputEl.focus({ preventScroll: true });
  } else if (document.activeElement === inputEl) {
    inputEl.blur();
  }

  for (let i = 0; i < text.length; i++) {
    // The field is the reader's again once the demo ended (New chat).
    if ((options.live && !options.live()) || inputEl.value !== text.slice(0, i)) return;
    showDemoInput(inputEl, text.slice(0, i + 1));
    const jitter = Math.random() * 6 - 3;
    await sleep(Math.max(4, speed + jitter));
    if (typeof inputEl.scrollTop === "number") inputEl.scrollTop = inputEl.scrollHeight;
  }

  if (!allowFocus && document.activeElement === inputEl) {
    inputEl.blur();
  }
}

function getBox(model) {
  const id = window.App.modelPrefs.find(pref => pref.key === model)?.responseId || MODEL_TO_BOX[model];
  const box = document.getElementById(id);
  if (!box || box.classList.contains("excluded") || box.style.display === "none") return null;
  return box;
}

function setSpinnerEl(box) {
  delete box.dataset.consensusAnswer;
  delete box.dataset.responseError;
  delete box.dataset.responseSkipped;
  box.dataset.responseState = 'pending';
  const p = box.querySelector(".collapsible-content");
  if (p) p.innerHTML = window.spinnerHTML;
}

window.setSpinnerEl = setSpinnerEl;

function renderDemoModelResponse(model, outputEl) {
  const markdown = demoResponseMarkdown(activeDemoData.responses[model] || "");
  const box = outputEl.closest('.response-box');
  if (box) box.dataset.responseState = 'complete';
  // Ohne Quellen, aber ueber denselben Weg wie eine echte Antwort: der
  // Renderer legt nebenbei die Kopier-/Bestantwort-Daten am Kasten ab.
  if (window.renderModelResponseWithSources) {
    window.renderModelResponseWithSources(outputEl, markdown, []);
    return;
  }
  if (window.injectMarkdown) window.injectMarkdown(outputEl, markdown);
}

// Keep the worked example on the regular Agent surfaces: the visitor can
// open Activity, inspect the other answers and apply or undo the finding.
// No account or model call is needed, even for the spreadsheet preview.
const DEMO_AGENT_ID = "demo";
const DEMO_AGENT_HASH = "demo-answer-v2";
// The demo enters a worked example. Its full work log stays available
// in Activity without making the visitor wait through a real calculation.
const DEMO_AGENT_QUESTION = demoInPageLanguage(
  "Should we buy the flat we rent in Leipzig for €310,000? We pay €925 a month and plan to stay 12 years."
).replace(/(\d) (?=€)/g, "$1\u00a0");
const DEMO_AGENT_STEPS = {
  plan: 50, search: 240, searched: 780, workspace: 920, write: 1100,
  run: 1290, ran: 1700, chart: 1750, sheet: 1940, compare: 2180,
  modelSpread: 1150, afterCompare: 420, review: 1150, checking: 900
};
const DEMO_AGENT_STREAM = { wordsPerTick: 3, tickMs: 48 };
const DEMO_AGENT_NOTES = demoInPageLanguage({
  plan: "I’ll compare what you’d own after 12 years. If you rent, you invest the difference.",
  computed: "I ran both scenarios and saved the figures in a spreadsheet.",
  compared: "One model favours buying, the other renting. Let’s check which leaves you with more after 12 years."
});
const DEMO_AGENT_PLAN = demoInPageLanguage([
  "Look up rents and owner costs in Leipzig",
  "Calculate 30 years of buying and renting",
  "Ask the other AIs for their view",
  "Write the answer"
]);
const DEMO_TAX_SOURCE = { url: "https://www.revosax.sachsen.de/vorschrift/19800", title: "Sächsisches Grunderwerbsteuersatzgesetz" };
const DEMO_AGENT_SOURCES = [
  { url: "https://www.leipzig.de/mietspiegel", title: "Mietspiegel der Stadt Leipzig" },
  { url: "https://www.finanztip.de/eigentumswohnung/hausgeld/", title: "Hausgeld: Laufende Kosten einer Eigentumswohnung" },
  DEMO_TAX_SOURCE
];
// The files of its workspace, named in the page's language; the files it
// shares are static (scripts/demo_assets.py writes them in both languages).
const DEMO_AGENT_FILES = demoInPageLanguage({
  script: "buy_vs_rent.py",
  chart: "chart.png",
  sheet: "buy-vs-rent.xlsx",
  task: "Calculate 30 years of buying and renting"
});
const DEMO_SHEET_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
function demoAgentShared() {
  const lang = window.App?.lang === "de" ? "de" : "en";
  return [{ id: "dec0de00000000000000000000000002", name: DEMO_AGENT_FILES.sheet, mime: DEMO_SHEET_MIME,
    kind: "vm_file", status: "ready", size: 8192, preview: true,
    demo: { file: `/static/demo/buy-vs-rent.${lang}.xlsx`, preview: `/static/demo/buy-vs-rent.${lang}.pdf` } }];
}
// What its script prints: a few of the 30 years (scripts/demo_assets.py),
// the year buying pulls ahead and the files it saved. Code output, so the
// numbers keep the program's format; its words are the page's.
const DEMO_AGENT_YEARS = [[0, 52950, 70000], [5, 104532, 112822], [9, 150924, 150123],
  [12, 189090, 179930], [20, 307364, 267223], [30, 484555, 379043]];
function demoRunOutput() {
  const t = window.App.t;
  const number = value => Math.round(value).toLocaleString("en-US");
  const cells = (...items) => items.map((item, index) => String(item).padStart(index ? 11 : 4)).join("");
  return [
    t("Draft with 3.5% property transfer tax"),
    cells(t("year", null, "demo output"), t("buying", null, "demo output"), t("renting", null, "demo output"),
      t("lead", null, "demo output")),
    ...DEMO_AGENT_YEARS.map(([year, buying, renting]) => cells(year, number(buying), number(renting), number(buying - renting))),
    t("Buying pulls ahead in year {year}.", { year: 9 }),
    t("Saved {chart} and {sheet}", { chart: DEMO_AGENT_FILES.chart, sheet: DEMO_AGENT_FILES.sheet })
  ];
}
// A reviewer's round without a note, in the words of agent_audit.review_text.
// The panel compares it as a value (agent-delegation.js NO_OBJECTION), so it
// is never translated.
const DEMO_NO_OBJECTIONS = "No objections.";

// The agent writes its own answer: the fixture as Markdown, the verdict in
// its first line bold.
function demoAgentAnswer() {
  return demoResponseMarkdown(activeDemoData.answer || "").replace(/^(.+)$/m, "**$1**");
}
function demoAgentModels() {
  return activeDemoModels.map(key => {
    const pref = window.App.modelPrefs.find(item => item.key === key);
    const select = pref && document.getElementById(pref.selectId);
    const option = select?.selectedOptions?.[0];
    return {
      key,
      provider: pref?.provider || key.toLowerCase(),
      label: (option?.textContent || "").trim() || pref?.label || key,
      model: select?.value || "",
      text: demoResponseMarkdown(activeDemoData.responses[key] || "")
    };
  });
}
// The reviewers' notes of the lineup on screen, numbered like the review's
// marks (agent_audit.place_marks `mark`).
function demoAgentNotes(models) {
  const keys = new Set(models.map(model => model.key));
  return (activeDemoData.notes || []).filter(note => keys.has(note.model))
    .map((note, index) => ({ ...note, mark: index + 1 }));
}
// compare_models as the review carries it (agent_comparison.py _rebuild):
// running until the first answer, partial while others still answer.
function demoAgentComparison(models, answered) {
  const pending = models.filter(model => !answered.includes(model));
  return {
    id: "demo-comparison",
    question: DEMO_TYPED_QUESTION,
    context: DEMO_SCENARIO_PROMPT.split("\n\n")[1] || "",
    asked: models.map(model => model.provider),
    status: !answered.length ? "running" : pending.length ? "partial" : "succeeded",
    answers: answered.map(model => ({
      provider: model.provider, provider_label: model.key,
      model: { label: model.label, model: model.model }, text: model.text, sources: []
    })),
    failed_models: [],
    ...(pending.length ? { pending_models: pending.map(model => ({ label: model.label, model: model.model })) } : {})
  };
}
// The review a real turn carries (agent_review, agent_comparison.snapshot):
// mode "audit", the reviewers, the comparison, once fixed the answer's
// version, and once reviewed the notes on its sentences.
function demoAgentReview({ models, comparison, status, answer = "", notes = null }) {
  const review = {
    version: 1, mode: "audit", status, answer_version: 0, answer_hash: "",
    comparisons: comparison ? [comparison] : [], versions: [],
    audit: {
      reviewers: models.map(model => ({
        provider: model.provider, provider_label: model.key,
        model: { label: model.label, model: model.model }, status: notes ? "completed" : "running"
      }))
    }
  };
  if (answer) {
    review.answer_version = 1;
    review.answer_hash = DEMO_AGENT_HASH;
    review.versions = [{ id: 1, text: answer, hash: DEMO_AGENT_HASH, status }];
  }
  if (notes) {
    const claims = [];
    for (const note of notes) {
      let claim = claims.find(item => item.anchor === note.anchor);
      if (!claim) {
        claim = { anchor: note.anchor, audit: true, kind: note.kind, agree: [], dissent: [] };
        claims.push(claim);
      }
      claim.dissent.push({ model: note.model, kind: note.kind, note: note.note, target: note.target, mark: note.mark });
    }
    Object.assign(review.audit, { claims, unplaced: [], process: [] });
  }
  return review;
}
// renderAnswer() in agent-chat.js, for a run that is not in the registry:
// the growing text through the streaming renderer, the final text once.
function showDemoAgentAnswer(body, text, streaming) {
  if (!body) return;
  const mode = streaming && window.renderMarkdownStream ? "stream" : "full";
  const entering = !body.dataset.markdown?.trim() && Boolean(text.trim());
  body.dataset.markdown = text;
  body.dataset.renderMode = mode;
  if (mode === "stream") window.renderMarkdownStream(body, text);
  else {
    window.resetMarkdownStream?.(body);
    window.injectMarkdown?.(body, text, []);
  }
  body._agentRenderSerial = (body._agentRenderSerial || 0) + 1;
  if (entering) window.App.agentActivity?.reveal(body);
}
function clearDemoAgentAnswer() {
  const body = document.getElementById("agentAnswerBody");
  releaseDemoDecision?.();
  window.App.agentWorkspace?.demo?.(null);
  if (!body) return;
  window.resetMarkdownStream?.(body);
  delete body.dataset.markdown;
  delete body.dataset.renderMode;
  body.classList.remove("is-answer-checking", "is-answer-check-done");
  body.replaceChildren();
  window.App.agentReview?.render(body, null, { key: DEMO_AGENT_ID });
  window.App.agentDelegation?.demo?.(null);
}
// The calls behind the turn, as agent-delegation.js shows a real one: the
// reviewers from the first step (one session each, its rounds and its final
// review), the AIs the agent asked once it asks; a reviewer and its answer
// share one icon. Token counts are estimated from the fixture texts (about
// 4 characters per token), so the panel reads like a run without claiming a
// measured one.
const DEMO_AGENT_PROMPT_TOKENS = 1180;
function demoAgentUsage(input, output) {
  return { input_tokens: DEMO_AGENT_PROMPT_TOKENS + Math.round(input.length / 4),
    output_tokens: Math.round(output.length / 4), complete: true };
}
// A reviewer's final review in the words of agent_audit.review_text.
function demoFinalReview(notes) {
  return notes.length
    ? notes.map(note => `- **${note.kind}** · “${note.target}”: ${note.note}`).join("\n")
    : DEMO_NO_OBJECTIONS;
}
function demoAgentCalls({ models, rounds, asked, answered, answer, reviewed, notes }) {
  const reviewers = models.map(model => {
    const own = notes.filter(note => note.model === model.key);
    const messages = [...rounds, ...(reviewed ? [{ kind: "result", text: demoFinalReview(own), created_at: reviewed }] : [])];
    return {
      id: `demo-review-${model.key}`, kind: "audit", title: `Review · ${model.label}`,
      status: reviewed ? "completed" : "working", created_at: rounds.started,
      model: { label: model.label, model: model.model, provider: model.key }, messages,
      usage: reviewed ? demoAgentUsage(answer, messages.at(-1).text) : null
    };
  });
  const comparisons = asked ? models.map(model => {
    const done = answered.includes(model);
    return {
      id: `demo-${model.key}`, kind: "comparison", title: `Comparison 1 · ${model.label}`,
      status: done ? "completed" : "working", created_at: asked,
      model: { label: model.label, model: model.model, provider: model.key },
      text: done ? model.text : "", usage: done ? demoAgentUsage(DEMO_SCENARIO_PROMPT, model.text) : null
    };
  }) : [];
  const metered = [...reviewers, ...comparisons].filter(call => call.usage);
  const usage = metered.length ? {
    input_tokens: metered.reduce((n, call) => n + call.usage.input_tokens, 0),
    output_tokens: metered.reduce((n, call) => n + call.usage.output_tokens, 0),
    complete: true, measured_calls: metered.length, unmetered_calls: 0
  } : null;
  return { agents: [...reviewers, ...comparisons], usage };
}

// Feed both versions through the normal reviewer. That keeps manual,
// automatic, inline and undone changes on the same path as a real turn.
function showDemoCheck(review, fix, done) {
  const { audit } = review;
  const claim = audit.claims.find(item => item.anchor === fix.anchor);
  const finding = { id: "demo-tax", on: "answer", kind: fix.kind, state: "checking", delivered: "final" };
  const [note] = claim.dissent;
  note.finding = finding.id;
  note.source = DEMO_TAX_SOURCE.url;
  audit.feedback = { status: done ? "done" : "checking", findings: [finding] };
  if (!done) return;
  const before = fix.anchor;
  const after = activeDemoData.corrected;
  Object.assign(finding, { state: "corrected", before, after, notes: [note] });
  audit.claims = audit.claims.filter(item => item !== claim);
  review.answer_version = 2;
  review.answer_hash = "demo-checked";
  review.versions.push({ id: 2, hash: review.answer_hash, status: review.status,
    text: review.versions[0].text.replace(before, after), corrects: 1 });
}

// Whole euros at years 5–20 from scripts/demo_assets.py. The chart and
// the download use the checked figures only, never the draft's rate.
const DEMO_LEADS = [-15743, -13960, -12069, -10064, -7937, -5680, -3285, -745,
  1951, 4810, 7844, 11061, 14475, 18094, 21933, 26003];

function demoNode(parent, tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  parent.append(el);
  return el;
}

function demoYears(parent) {
  const { t, format } = window.App;
  const chart = demoNode(parent, "div", "demo-years");
  const heading = demoNode(chart, "div", "demo-years-heading");
  const label = demoNode(heading, "label", "", t("How long would you stay?"));
  const value = demoNode(heading, "span", "demo-duration");
  const result = demoNode(chart, "output", "demo-outcome");
  const plot = demoNode(chart, "div", "demo-plot");
  const bars = DEMO_LEADS.map(amount => {
    const bar = demoNode(plot, "span", amount > 0 ? "is-buying" : "is-renting");
    bar.style.height = Math.abs(amount) / 440 + "%";
    return bar;
  });
  demoNode(plot, "small", "demo-rent-label", t("Renting leads"));
  demoNode(plot, "small", "demo-buy-label", t("Buying leads"));
  const slider = demoNode(chart, "input", "demo-years-slider");
  slider.id = label.htmlFor = "demoYears";
  result.setAttribute("for", slider.id);
  Object.assign(slider, { type: "range", min: "5", max: "20", step: "1", value: "12" });
  const scale = demoNode(chart, "div", "demo-scale");
  for (const year of [5, 10, 15, 20]) demoNode(scale, "span", "", String(year));
  function update() {
    const index = slider.valueAsNumber - Number(slider.min);
    bars.forEach((bar, i) => bar.classList.toggle("is-current", index === i));
    const lead = DEMO_LEADS[index];
    const amount = format.number(Math.abs(lead));
    value.textContent = t("{years} years", { years: slider.value });
    slider.setAttribute("aria-valuetext", value.textContent);
    result.textContent = lead > 0 ? t("Buying leads by €{amount}", { amount }) : t("Renting leads by €{amount}", { amount });
  }
  slider.addEventListener("input", update);
  update();
  return chart;
}

let releaseDemoDecision;
function showDemoDecision(body, review, fix, live) {
  const { t, modelPrefs, agentWorkspace } = window.App;
  const reviewer = modelPrefs.find(pref => pref.key === fix.model);
  const attribution = { model: reviewer?.label || fix.model };
  const panel = document.createElement("section");
  panel.className = "demo-decision";
  panel.setAttribute("data-i18n-skip", "");
  const note = demoNode(panel, "div", "demo-finding");
  const name = demoNode(note, "div", "demo-byline");
  const mark = window.App.createModelMark?.(reviewer || fix.model);
  if (mark) name.append(mark);
  demoNode(name, "strong", "", t("{model} spotted a mistake", attribution));
  const law = demoNode(name, "a", "", t("Tax law"));
  law.href = DEMO_TAX_SOURCE.url;
  law.target = "_blank";
  law.rel = "noopener noreferrer";
  demoNode(note, "p", "", fix.note);
  demoNode(note, "p", "demo-invitation", t("Update the answer. Does buying still win?"));
  const chart = demoYears(panel);
  const hint = demoNode(panel, "p", "demo-assumptions");
  const other = modelPrefs.find(pref => pref.key === activeDemoData.notes.find(n => n.kind === "doubtful")?.model);
  if (reviewer && other && review.comparisons[0]?.answers.length >= 2) {
    const compare = demoNode(panel, "button", "demo-compare");
    compare.type = "button";
    for (const [model, label] of [[reviewer, t("{model} leans towards buying", { model: reviewer.label })],
      [other, t("{model} leans towards renting", { model: other.label })]]) {
      const row = demoNode(compare, "span", "demo-opinion", label);
      const icon = window.App.createModelMark?.(model);
      if (icon) row.prepend(icon);
    }
    demoNode(compare, "span", "chevron").setAttribute("aria-hidden", "true");
    compare.setAttribute("aria-label", t("Compare the two model answers"));
    compare.addEventListener("click", async () => {
      // Two beside each other can only be asked for once the reader is there.
      await window.App.later?.load("answer-reader");
      if (!live()) return;
      const context = window.App.agentReview.contextFor(review, review.comparisons[0].id);
      if (!context) return;
      window.App.answerReader.openContext(context, { trigger: compare });
      // The reader already presents swipeable pages on a phone.
      const pair = document.querySelector('#answerReaderCompare[aria-pressed="false"]');
      if (pair?.getClientRects().length) pair.click();
    });
  }
  const prompt = document.getElementById("postDemoLoginPrompt");
  let checked;
  function sync() {
    if (!live()) { dispose(); return; }
    const current = body.dataset.markdown === review.versions[1].text;
    if (checked === current) return;
    checked = current;
    chart.hidden = !checked;
    note.hidden = checked;
    document.body.classList.toggle("has-demo-finding", !checked);
    hint.textContent = checked
      ? t("{model} corrected the tax rate from 3.5% to 5.5%. The extra €6,200 increases the loan and its interest.",
          attribution)
      : t("Interactive demo with a sample calculation");
    if (checked) {
      agentWorkspace?.demo(body, demoAgentShared());
    } else {
      agentWorkspace?.demo(null);
    }
    body.after(panel);
    document.body.classList.add("has-demo-decision");
    // The guest sign-in and the signed-in composer's fade can both hide
    // the comparison. Keep the correction in sight on very short screens.
    requestAnimationFrame(() => {
      if (!panel.isConnected || window.scrollY > 0) return;
      const composer = panel.closest(".container")?.querySelector(".input-section");
      const answer = body.closest("#agentAnswer");
      if (!composer || !answer) return;
      const fade = parseFloat(getComputedStyle(composer).getPropertyValue("--composer-fade-height")) || 0;
      const edge = composer.getBoundingClientRect().top - fade - 8;
      const last = panel.querySelector(".demo-compare") || (checked ? chart : note);
      if (last.getBoundingClientRect().bottom <= edge) return;
      const top = document.querySelector(".app-mobile-header")?.getBoundingClientRect().bottom || 0;
      const room = answer.getBoundingClientRect().top - top;
      if (room > 0) window.scrollBy({ top: room, behavior: demoMotionAllowed() ? "smooth" : "instant" });
    });
  }
  // An inline change, Undo and automatic application all publish the
  // visible Markdown. A saved chat can replace the demo without New chat.
  const observer = new MutationObserver(sync);
  function dispose() {
    observer.disconnect();
    panel.remove();
    document.body.classList.remove("has-demo-decision", "has-demo-finding");
    if (prompt) prompt.hidden = true;
    releaseDemoDecision = null;
  }
  releaseDemoDecision = dispose;
  observer.observe(body, { attributeFilter: ["data-markdown"] });
  observer.observe(document.body, { attributeFilter: ["class"] });
  sync();
}

async function runAgentDemoFlow(runId) {
  const App = window.App;
  window.hideConsensusOutput?.();
  // Once agent-chat.js has let go of the demo (a run, a saved chat or a new
  // chat took the panel), nothing more is written into it.
  let shown = false;
  const live = () => runId === demoRunId && (!shown || document.body.classList.contains("agent-demo-active"));
  const sendBtn = document.getElementById("sendButton");
  if (sendBtn) sendBtn.disabled = true;
  App.state.set("currentEvidenceSources", [], "evidence");

  const qi = document.getElementById("questionInput");
  const showQuestion = qi && !qi.value;
  if (showQuestion) {
    showDemoInput(qi, DEMO_AGENT_QUESTION);
    await sleep(demoMotionAllowed() ? 650 : 0);
  }
  if (!live()) return;

  window.exitHeroMode?.();
  App.state.set("lastQuestion", DEMO_AGENT_QUESTION, "run");
  App.setThreadQuestion?.(DEMO_AGENT_QUESTION);
  clearDemoInput();
  window.syncDemoChipState?.();
  clearDemoAgentAnswer();
  const host = App.agentChat?.demoView?.(true);
  shown = Boolean(host);
  // Skipping only releases the clock. The same events build a complete
  // review, including the files and the other models' answers.
  let skipped = false;
  let resume;
  const pause = ms => skipped ? Promise.resolve() : new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    resume = () => { clearTimeout(timer); resolve(); };
  });
  const skip = document.getElementById("demoAnswerButton");
  if (skip && shown && App.native?.can("chat-header")) {
    skip.hidden = false;
    skip.onclick = () => {
      if (!live()) return;
      skipped = true;
      resume?.();
    };
  }
  const body = document.getElementById("agentAnswerBody");
  const models = demoAgentModels();
  const notes = demoAgentNotes(models);
  const answer = demoAgentAnswer();
  const started = Date.now();
  const iso = ms => new Date(skipped ? Date.now() : started + ms).toISOString();
  const events = [];
  // The reviewers' rounds on the work so far; `started` dates their sessions.
  const rounds = [];
  rounds.started = iso(DEMO_AGENT_STEPS.plan);
  const answered = [];
  let review = null;
  let answerText = "";
  let running = true;
  let following = false;
  let asked = "";
  let reviewed = "";

  const paint = () => {
    if (!live() || !host || (skipped && running)) return;
    App.agentActivity?.render(host, {
      events, review, running, answerText,
      responding: Boolean(answerText),
      status: running ? "running" : "succeeded",
      elapsedMs: Date.now() - started
    });
    App.planBar?.follow(document.body.classList.contains("agent-demo-active") ? { key: `demo-${runId}`, running, events } : null);
    // The reviewers follow from the first step, as in a real turn.
    if (following && document.body.classList.contains("agent-demo-active")) {
      App.agentDelegation?.demo?.({ turnId: `demo-${runId}`, running,
        ...demoAgentCalls({ models, rounds, asked, answered, answer, reviewed, notes: reviewed ? notes : [] }) });
    }
  };
  const at = async ms => {
    const wait = started + ms - Date.now();
    if (wait > 0) await pause(wait);
    return live();
  };
  const round = ms => rounds.push({ kind: "round", text: DEMO_NO_OBJECTIONS, created_at: iso(ms) });
  // A step that changes is a new event in its old place, as a real turn's
  // update arrives (agent-activity.js redraws an event only as a new object
  // or with a new status, stamp).
  const step = (id, changes) => {
    const index = events.findIndex(item => item.id === id);
    const item = { ...(index >= 0 ? events[index] : { version: 1, kind: "tool", id }), ...changes };
    if (index >= 0) events[index] = item; else events.push(item);
    return item;
  };
  // The plan as the agent updates it: `current` is the step it is on.
  let plans = 0;
  const plan = current => events.push({ version: 1, kind: "tool", id: `demo-plan-${++plans}`, name: "update_plan",
    status: "succeeded", items: DEMO_AGENT_PLAN.map((content, index) => ({ content,
      status: index < current ? "completed" : index === current ? "in_progress" : "pending" })) });
  paint();

  if (!await at(DEMO_AGENT_STEPS.plan)) return;
  if (skipped) rounds.started = iso(0);
  plan(0);
  events.push({ version: 1, kind: "progress", id: "demo-note-plan", text: DEMO_AGENT_NOTES.plan });
  following = true;
  paint();

  // The search, with the pages it found.
  if (!await at(DEMO_AGENT_STEPS.search)) return;
  step("demo-search", { name: "web_search", status: "running" });
  paint();
  if (!await at(DEMO_AGENT_STEPS.searched)) return;
  step("demo-search", { status: "succeeded", count: DEMO_AGENT_SOURCES.length, sources: DEMO_AGENT_SOURCES });
  round(DEMO_AGENT_STEPS.searched);
  paint();

  // Its workspace: the script, the run and its output, the files it shares.
  if (!await at(DEMO_AGENT_STEPS.workspace)) return;
  plan(1);
  step("demo-workspace", { name: "open_workspace", status: "running", task: DEMO_AGENT_FILES.task });
  paint();
  if (!await at(DEMO_AGENT_STEPS.write)) return;
  step("demo-workspace", { status: "succeeded" });
  step("demo-write", { name: "vm_write_file", status: "running", path: DEMO_AGENT_FILES.script });
  paint();
  if (!await at(DEMO_AGENT_STEPS.run)) return;
  step("demo-write", { status: "succeeded" });
  const command = `python ${DEMO_AGENT_FILES.script}`;
  step("demo-run", { name: "vm_exec", status: "running", command, started_at: iso(DEMO_AGENT_STEPS.run), output: "" });
  paint();
  if (!await at(DEMO_AGENT_STEPS.ran)) return;
  step("demo-run", { status: "succeeded", exit_code: 0, output: demoRunOutput().join("\n"),
    duration_ms: DEMO_AGENT_STEPS.ran - DEMO_AGENT_STEPS.run });
  events.push({ version: 1, kind: "progress", id: "demo-note-computed", text: DEMO_AGENT_NOTES.computed });
  round(DEMO_AGENT_STEPS.ran);
  paint();
  for (const [id, path, ms] of [["demo-chart", DEMO_AGENT_FILES.chart, DEMO_AGENT_STEPS.chart],
    ["demo-sheet", DEMO_AGENT_FILES.sheet, DEMO_AGENT_STEPS.sheet]]) {
    if (!await at(ms)) return;
    step(id, { name: "vm_share_file", status: "running", path });
    paint();
    if (!await at(ms + 130)) return;
    step(id, { status: "succeeded" });
    paint();
  }

  // compare_models: the AIs answer independently, each on its own beat.
  if (!await at(DEMO_AGENT_STEPS.compare)) return;
  plan(2);
  step("demo-compare", { name: "compare_models", status: "running" });
  asked = iso(DEMO_AGENT_STEPS.compare);
  review = demoAgentReview({ models, comparison: demoAgentComparison(models, answered), status: "required" });
  paint();
  const order = DEMO_PHASES.order.filter(key => models.some(model => model.key === key))
    .concat(models.map(model => model.key).filter(key => !DEMO_PHASES.order.includes(key)));
  for (let i = 0; i < order.length; i++) {
    const landing = DEMO_AGENT_STEPS.compare + Math.round(DEMO_AGENT_STEPS.modelSpread * ((i + 1) / order.length) ** 1.15);
    if (!await at(landing)) return;
    answered.push(models.find(model => model.key === order[i]));
    review = demoAgentReview({ models, comparison: demoAgentComparison(models, answered), status: "required" });
    paint();
  }
  step("demo-compare", { status: "succeeded" });
  events.push({ version: 1, kind: "progress", id: "demo-note-compared", text: DEMO_AGENT_NOTES.compared });
  round(DEMO_AGENT_STEPS.compare + DEMO_AGENT_STEPS.modelSpread);
  paint();

  if (!await at(DEMO_AGENT_STEPS.compare + DEMO_AGENT_STEPS.modelSpread + DEMO_AGENT_STEPS.afterCompare)) return;
  plan(3);
  events.push({ version: 1, kind: "status", id: "demo-status", status: "responding" });
  const tokens = answer.match(/\s+|[^\s]+/g) || [];
  let index = 0;
  if (!demoMotionAllowed()) { index = tokens.length; answerText = answer; }
  while (!skipped && index < tokens.length) {
    let added = 0;
    while (index < tokens.length && added < DEMO_AGENT_STREAM.wordsPerTick) {
      const token = tokens[index++];
      answerText += token;
      if (token.trim()) added++;
    }
    showDemoAgentAnswer(body, answerText, true);
    paint();
    await pause(DEMO_AGENT_STREAM.tickMs);
    if (!live()) return;
  }
  if (skipped) answerText = answer;
  showDemoAgentAnswer(body, answerText, false);

  const comparison = demoAgentComparison(models, answered);
  events.push({ version: 1, kind: "tool", id: "demo-plan-done", name: "update_plan", status: "succeeded",
    items: DEMO_AGENT_PLAN.map(content => ({ content, status: "completed" })) });
  step("demo-review", { name: "audit_answer", status: "running" });
  review = demoAgentReview({ models, comparison, status: "running", answer: answerText });
  body?.classList.add("is-answer-checking");
  const evidence = { key: DEMO_AGENT_ID, question: DEMO_AGENT_QUESTION, sources: DEMO_AGENT_SOURCES };
  review.audit.feedback = { status: "live", findings: [] };
  App.agentReview?.render(body, review, { ...evidence, ended: false });
  paint();
  await pause(DEMO_AGENT_STEPS.review);
  if (!live()) return;

  step("demo-review", { status: "succeeded" });
  reviewed = new Date().toISOString();
  review = demoAgentReview({ models, comparison, status: "succeeded", answer: answerText, notes });
  const fix = notes.find(note => note.kind === "wrong");
  if (fix && body) {
    showDemoCheck(review, fix, false);
    App.agentReview.render(body, review, { ...evidence, ended: false });
    paint();
    await pause(DEMO_AGENT_STEPS.checking);
    // When skipping, give the review renderer one frame to register the
    // draft. Otherwise it treats both versions as a single buffered reply.
    if (skipped) await new Promise(resolve => requestAnimationFrame(resolve));
    if (!live()) return;
    review = demoAgentReview({ models, comparison, status: "succeeded", answer: answerText, notes });
    showDemoCheck(review, fix, true);
  }
  running = false;
  paint();
  if (body) {
    body.classList.remove("is-answer-checking");
    body.classList.add("is-answer-check-done");
    setTimeout(() => body.classList.remove("is-answer-check-done"), 450);
  }
  // Demo results are a local preview: no bookmark, no vote, no telemetry.
  App.agentReview?.render(body, review, { ...evidence, ended: true, reveal: true });
  if (fix && body) showDemoDecision(body, review, fix, live);
  showPostDemoLoginPrompt();
}

function finishDemoPlayback() {
  playingDemo = 0;
  clearDemoInput();
  window.updateQuestionInputAccess?.();
  const skip = document.getElementById("demoAnswerButton");
  if (skip) {
    skip.hidden = true;
    skip.onclick = null;
  }
  window.App.nativeChat?.sync();
}

// A real run may already own the panel when the next timer fires.
document.getElementById("newRunButton")?.addEventListener("click", () => {
  const prompt = document.getElementById("postDemoLoginPrompt");
  if (prompt && !prompt.hidden) {
    prompt.hidden = true;
    prompt.classList.remove("is-visible");
  }
  const agent = document.body.classList.contains("agent-demo-active");
  if (!agent && !demoPlaying()) return;
  demoRunId++;
  finishDemoPlayback();
  if (agent) {
    clearDemoAgentAnswer();
    window.App.planBar?.follow(null);
    window.App.agentChat?.demoView?.(false);
  }
});

// Model preferences can be ready before the deferred agent panel. Choosing
// the mode in that gap would play Compare even for an Agent visitor.
function whenAppReady() {
  if (window.App?.agentChat?.demoView || document.readyState === "complete") return Promise.resolve();
  return new Promise(resolve => {
    document.addEventListener("DOMContentLoaded", resolve, { once: true });
    window.addEventListener("load", resolve, { once: true });
  });
}

async function runDemoFlow() {
  await whenAppReady();
  // The demonstration always uses the complete Daily lineup (the app's default
  // preset), not the intersection of its fixture authors with a previous
  // Open Models/Custom choice.
  // Shown only: it does not become the visitor's (or the account's) choice.
  window.App.previewConsensusPreset?.('fast');
  window.App.answerReader?.reset?.();
  const daily = window.CONSENSUS_PRESETS?.find(preset => preset.id === 'fast');
  activeDemoModels = (window.App.modelPrefs || []).filter(pref => daily?.models?.[pref.provider]).map(pref => pref.key);
  activeDemoData = buildDemoDataForModels(activeDemoModels);
  // Agent (the default, also for guests who come from the landing page)
  // plays an Agent turn (its reviewers and the AIs it asks are this lineup);
  // a chosen Compare plays the lineup's answer windows side by side.
  const runId = ++demoRunId;
  playingDemo = runId;
  window.App.demoPlaying = demoPlaying;
  window.App.nativeChat?.sync();
  try {
    if (window.App.runMode?.preference?.() === "agent" && window.App.agentChat?.demoView) {
      await runAgentDemoFlow(runId);
    } else {
      await runCompareDemoFlow(runId);
    }
  } finally {
    if (playingDemo === runId) finishDemoPlayback();
  }
}

async function runCompareDemoFlow(runId) {
  window.enterDirectComparisonView?.();
  const live = () => runId === demoRunId;
  const sendBtn = document.getElementById("sendButton");
  if (sendBtn) sendBtn.disabled = true;
  // A saved Consensus answer that was on screen leaves.
  window.hideConsensusOutput?.();

  window.App.state.set("currentEvidenceSources", [], "evidence");
  window.renderEvidenceSources?.([]);

  const qi = document.getElementById("questionInput");
  const showQuestion = qi && !qi.value;
  if (showQuestion && DEMO_PHASES.preType) {
    const typed = DEMO_TYPED_QUESTION.slice(0, DEMO_PHASES.typeChars);
    await typeIntoInput(qi, typed, DEMO_PHASES.typeSpeed, { live });
    // Die Eckdaten tippt niemand ab; sie werden eingefuegt. Deshalb erscheinen
    // sie in einem Zug, mit einer kurzen Pause davor, damit sichtbar bleibt,
    // dass Frage und Eckdaten zwei verschiedene Dinge sind.
    await sleep(340);
    if (!live()) return;
    if (qi.value === typed) {
      showDemoInput(qi, DEMO_SCENARIO_PROMPT);
    }
    await sleep(DEMO_PHASES.pauseAfterTypingAll);
  }
  if (!live()) return;

  // Die fertig getippte Frage wird jetzt "abgeschickt": Sie wandert in den
  // Thread-Kopf und verschwindet wie bei einem echten Lauf aus dem Composer.
  // Erst danach beginnen Fortschrittsanzeige und Modell-Spinner.
  window.App.state.set("lastQuestion", DEMO_SCENARIO_PROMPT, "run");
  window.App?.setThreadQuestion?.(DEMO_SCENARIO_PROMPT);
  clearDemoInput();
  window.syncDemoChipState?.();

  window.setAgentModeStatus?.("running");
  activeDemoModels.forEach(key => {
    const box = getBox(key);
    if (box) setSpinnerEl(box);
  });

  // Jede Modellantwort läuft zeitversetzt als Streaming-Response ein und wird
  // danach wie eine echte Antwort gerendert (renderDemoModelResponse).
  await Promise.all(activeDemoModels.map(model =>
    new Promise(resolve => {
      const start = DEMO_STREAM_STARTS[model] ?? (activeDemoData.delays[model] || 1800);
      setTimeout(async () => {
        const box = live() ? getBox(model) : null;
        const p = box?.querySelector(".collapsible-content");
        if (!p) { resolve(); return; }
        await streamDemoInto(p, activeDemoData.responses[model] || "", runId, DEMO_RESPONSE_STREAM);
        if (runId === demoRunId) renderDemoModelResponse(model, p);
        resolve();
      }, start);
    })
  ));

  if (runId !== demoRunId) return;
  // Compare ends after the lineup's answers.
  window.setAgentModeStatus?.("complete");
  showPostDemoLoginPrompt();
}

// "Try the demo" stands in the template (index.html), hidden; app-bootstrap.js
// shows it in the first frame unless this browser has used or typed past it
// (demoChipDismissed), so the composer never swaps Send for it in front of
// the reader. This wires it up once and keeps the offer in step with the
// field. It stays a one-time offer: the first keystroke retires it for
// good, and it fades out while Send fades in at the same end of the row.
const DEMO_SWAP_MS = 180;
function demoMotionAllowed() {
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

// Whatever appears in the send slot fades in where the other one stood.
function fadeInSlot(node) {
  if (!node || !demoMotionAllowed() || typeof node.animate !== "function") return;
  node.animate([{ opacity: 0, transform: "scale(.92)" }, { opacity: 1, transform: "none" }],
    { duration: DEMO_SWAP_MS, easing: "cubic-bezier(.22, 1, .36, 1)" });
}

function retireDemoChip(btn, storage) {
  storage?.setItem("demoChipDismissed", "1");
  if (!btn.isConnected || btn.classList.contains("is-leaving")) return;
  const sendBtn = document.getElementById("sendButton");
  if (!demoMotionAllowed() || typeof btn.animate !== "function") {
    btn.remove();
    return;
  }
  // Out of the row while it fades (components-misc.css .demo-chip.is-leaving), so
  // Send takes its place at once and nothing beside it moves.
  btn.classList.add("is-leaving");
  btn.tabIndex = -1;
  fadeInSlot(sendBtn);
  btn.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.96)" }],
    { duration: DEMO_SWAP_MS - 40, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" })
    .finished.catch(() => {}).then(() => btn.remove());
}

function createStartDemoChip() {
  const storage = getDemoStorage();
  const container = document.querySelector(".chat-input-container");
  const btn = container?.querySelector(".demo-chip");
  if (!btn) return;
  if (storage?.getItem("demoChipDismissed")) {
    btn.remove();
    return;
  }
  if (btn.dataset.wired) return;
  btn.dataset.wired = "true";
  btn.hidden = false;
  const questionInput = document.getElementById("questionInput");

  let chipShown = null;
  const syncChipState = () => {
    if (!btn.isConnected || btn.classList.contains("is-leaving")) return;
    const hasQuestionText = Boolean(questionInput?.value.length);
    container.classList.toggle("has-question-input", hasQuestionText);
    btn.tabIndex = hasQuestionText ? -1 : 0;
    // A filled-in example or draft hands the slot to Send and back; only a
    // change, never the first sync, moves anything.
    if (chipShown !== null && chipShown === hasQuestionText) {
      fadeInSlot(hasQuestionText ? document.getElementById("sendButton") : btn);
    }
    chipShown = !hasQuestionText;
  };

  window.syncDemoChipState = syncChipState;

  if (questionInput) {
    questionInput.addEventListener("input", event => {
      if (questionInput.value.length && (event.isTrusted || window.App.nativeChat?.isEdit(event))) {
        retireDemoChip(btn, storage);
        container.classList.add("has-question-input");
        return;
      }
      syncChipState();
    });
    questionInput.addEventListener("change", syncChipState);
  }

  btn.addEventListener("click", async () => {
    storage?.setItem("demoChipDismissed", "1");
    btn.remove();
    await runDemoFlow();
  });

  syncChipState();
}

window.runDemoFlow = runDemoFlow;
window.createStartDemoChip = createStartDemoChip;
createStartDemoChip();

/* === DEMO: Auto-Start von der Landingpage (/app?demo=1) ================ */
// Der Link zur Demo öffnet die App, damit anschließend direkt die eigene Frage gestellt werden kann.
function maybeAutoStartDemo() {
  let shouldStart = false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("demo") === "1") {
      shouldStart = true;
      // Parameter entfernen, damit Reload/Bookmark die Demo nicht erneut startet.
      params.delete("demo");
      const query = params.toString();
      window.history.replaceState(
        null, "",
        window.location.pathname + (query ? "?" + query : "") + window.location.hash
      );
    }
  } catch (e) {
    return;
  }
  if (!shouldStart) return;

  // Auto-Start ersetzt den Chip-Klick: Chip einmalig als erledigt markieren.
  getDemoStorage()?.setItem("demoChipDismissed", "1");

  const start = () => {
    document.querySelector(".chat-input-container .demo-chip")?.remove();
    window.trackAppEvent?.("app_demo_autostart", { source: "landing" });
    runDemoFlow();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
}
maybeAutoStartDemo();

// Whoever just watched the demo is most likely new: open on "Sign up".
document.getElementById("postDemoLoginButton")?.addEventListener("click", event => {
  if (window.App?.openAuthModal) {
    window.App.openAuthModal("register", event.currentTarget, "post_demo");
    return;
  }
  const modal = document.getElementById("loginModal");
  if (!modal || !window.App?.modalDialog) return;

  window.App.modalDialog.open(modal, { opener: event.currentTarget, focus: document.getElementById("loginEmail") });
  window.trackAppEvent?.("auth_modal_open", { source: "post_demo" });
});

function toggleSettingsCollapse(contentId, arrowId) {
  const content = document.getElementById(contentId);
  const arrow = document.getElementById(arrowId);
  if (!content) return;

  // The initial closed state comes from a template CSS class. Inspect the
  // effective value so the first click opens it even before an inline value
  // has ever been written.
  const opening = window.getComputedStyle(content).display === "none";
  if (opening) {
    content.style.display = "block";
    if (arrow) arrow.classList.add("rotated");
    if (arrow) arrow.innerHTML = "&#9650;";
  } else {
    content.style.display = "none";
    if (arrow) arrow.classList.remove("rotated");
    if (arrow) arrow.innerHTML = "&#9660;";
  }
  // The header is a role=button: screen readers hear open or closed from it.
  document.querySelector(`[aria-controls="${contentId}"]`)?.setAttribute("aria-expanded", String(opening));
}

window.toggleSettingsCollapse = toggleSettingsCollapse;
