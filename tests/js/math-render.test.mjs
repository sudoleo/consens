/**
 * math-render.js -- der gemeinsame LaTeX-Pfad von Konsens, Key claims und
 * Share-Seiten.
 *
 * Zwei Dinge stehen hier auf dem Spiel, und beide sind still: Markdown frisst
 * die Escapes INNERHALB einer Formel ("17{,}5\%" -> "17{,}5%", und "%" ist in
 * TeX ein Kommentar, der den Rest der Zeile verschluckt), und dasselbe
 * Dollarzeichen traegt in denselben Antworten Betraege ("6,7 Mrd. $ in Q1").
 * Beides faellt visuell kaum auf und veraendert trotzdem, was dasteht.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

function bootRenderPipeline() {
  // Pinned test dependencies mirror the CDN versions in templates/index.html.
  return loadScripts([
    "node_modules/marked/marked.min.js",
    "node_modules/dompurify/dist/purify.min.js",
    "node_modules/katex/dist/katex.min.js",
    "node_modules/katex/dist/contrib/auto-render.min.js",
    "static/js/math-render.js",
    "static/js/markdown-stream.js",
  ], { body: '<div id="answer"></div>' });
}

const screenshotFormulas = [
  String.raw`\[
(y^2+py+q)(y^2-py+r)
=
y^4+(q+r-p^2)y^2+p(r-q)y+qr.
\]`,
  String.raw`\[
v^3-48v+64
=
128\cos(3\theta)+64.
\]`,
  ...["1,2", "3,4"].flatMap((indices, index) => {
    const sign = index ? "+" : "-";
    const radicandSign = index ? "-" : "+";
    return [
      `\\[\nt_{${indices}}\n=\n${sign}\\frac p2 \\pm \\frac{i}{2} \\sqrt{u+12${radicandSign}\\frac{16}{p}}.\n\\]`,
      `\\[\n\\boxed{ x_{${indices}}\n=\n1${sign}\\frac p2 \\pm \\frac{i}{2} \\sqrt{u+12${radicandSign}\\frac{16}{p}} }\n\\]`,
    ];
  }),
];

// test_math_assets.py reads the same list.
const DOLLARS = JSON.parse(readFileSync(path.join(ROOT, "tests/fixtures/dollar-math.json"), "utf8"));

describe("Markdown and KaTeX integration", () => {
  it.each(DOLLARS.formulas)("sets a formula between double dollars: %j", (formula) => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    window.injectMarkdown(answer, `Es gilt:\n\n${formula}\n\nDanach.`);
    expect(answer.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(answer.textContent).not.toContain("$$");
    expect(window.ConsensusMath.openingAt(formula, 0)).toEqual({ end: formula.length });
  });

  it.each(DOLLARS.prices)("leaves price classes to the text: %j", (text) => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    window.injectMarkdown(answer, text);
    expect(answer.querySelector(".katex, .katex-error")).toBeNull();
    const dollars = value => value.match(/\$/g).length;
    expect(dollars(answer.textContent)).toBe(dollars(text));
    expect(answer.textContent).not.toContain("**");
    if (text.startsWith("| Lokal")) {
      expect([...answer.querySelectorAll("td")].map(cell => cell.textContent))
        .toEqual(["Osteria", "$$", "Pasta", "Sushi Ko", "$$$", "Sushi", "Trattoria", "$$", "Pizza"]);
    }
    window.injectMarkdown(answer, `${text}\n\n$$x^2 = 4$$`);
    expect(answer.querySelectorAll(".katex-display")).toHaveLength(1);
  });

  it("does not hold back a growing answer behind a price class", () => {
    const { window } = bootRenderPipeline();
    const { openingAt } = window.ConsensusMath;
    expect(openingAt("$$", 0)).toEqual({ open: true });
    expect(openingAt("$$ E = m", 0)).toEqual({ open: true });
    for (const text of ["$$ | Pasta", "$$) und", "$$ = 20", "$$$", "$$ sehr gutes Essen"]) expect(openingAt(text, 0)).toBeNull();
  });

  it.each(screenshotFormulas)("typesets the complete screenshot formula: %s", (formula) => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    window.injectMarkdown(answer, `## Ergebnis\n\n${formula}\n\nWeiter **im Text**.`);
    expect(answer.querySelectorAll("h1, h2")).toHaveLength(1);
    expect(answer.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(answer.querySelector(".katex-error")).toBeNull();
    expect(answer.querySelector("annotation").textContent).toBe(formula.slice(2, -2));
    expect(answer.querySelector("strong").textContent).toBe("im Text");
    window.close();
  });

  it("reads LaTeX in bare brackets as display math, but not links or citations", () => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    window.injectMarkdown(answer, String.raw`So, conditioning on a goat being revealed, [
P(\text{initial choice correct}\mid\text{goat revealed})
=\frac{(1/3)\cdot1}{(1/3)\cdot1+(2/3)\cdot(1/2)} =\frac12.
] The remaining door also has [S1] and [a \LaTeX guide](https://example.com).`);
    expect(answer.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(answer.querySelector(".katex-error")).toBeNull();
    expect(answer.querySelector("annotation").textContent).toContain(String.raw`\frac12.`);
    expect(answer.querySelector("a").getAttribute("href")).toBe("https://example.com");
    expect(answer.textContent).toContain("[S1]");
    const { prepareMarkdown } = window.ConsensusMath;
    for (const plain of ["[ ] todo", "[1, 3]", "[ see \\cite ](https://x.y)", "a [ b ] c"]) {
      expect(prepareMarkdown(plain).replace(/\\\\/g, "\\")).toBe(plain);
    }
    window.close();
  });

  it("recovers a formula once its streaming delimiter is complete", async () => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    const stream = window.createStreamRenderer(answer, () => true);
    const formula = screenshotFormulas[0];
    stream.append(formula.slice(0, -2));
    stream.append(formula.slice(-2));
    await new Promise(resolve => window.setTimeout(resolve, 150));
    stream.stop();
    expect(answer.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(answer.querySelector("h1, h2, .katex-error")).toBeNull();
    window.close();
  });

  it.each([
    "$$\nx_1+x_2\n=\ny^2\n$$",
    String.raw`\begin{align}
x_1+x_2
=
y^2
\end{align}`,
    "\\[\nx_1+x_2\n- y\n= 17{,}5\\%\n\\]",
  ])("preserves other display delimiters and formula punctuation: %s", (formula) => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    window.injectMarkdown(answer, formula);
    expect(answer.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(answer.querySelector("h1, h2, li, em, .katex-error")).toBeNull();
    expect(answer.querySelector("annotation").textContent).toContain("=");
    window.close();
  });

  it("typesets bare TeX scripts written without any delimiter", () => {
    // Eine echte Antwort (ETH-Frage): kein einziges "$", Exponenten in
    // TeX-Klammern, dazwischen Unicode und ein Link mit Unterstrich.
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    window.injectMarkdown(answer, [
      "ETH sagt: es gibt ein ε > 0, sodass 3-SAT **nicht** in Zeit O(2^{εn}) läuft"
        + " ([Skript](https://example.org/FGC_HWs_{2}.pdf)); s₃ = inf{c : 3-SAT in 2^{cn}}.",
      "",
      "- jedes NP-Problem in 2^{n^{o(1)}}, aber nicht 2^{√n} oder 2^{n/log²ⁿ}",
      "- s_k = 0 für alle k, und 3^w bleibt Text",
    ].join("\n"));
    const formulas = Array.from(answer.querySelectorAll(".katex annotation"), (el) => el.textContent);
    expect(formulas).toEqual(["2^{εn}", "2^{cn}", "2^{n^{o(1)}}", "2^{√n}", "2^{n/log²ⁿ}"]);
    expect(answer.querySelector(".katex-error")).toBeNull();
    expect(answer.querySelector("a").getAttribute("href")).toBe("https://example.org/FGC_HWs_%7B2%7D.pdf");
    expect(answer.querySelector("strong").textContent).toBe("nicht");
    expect(answer.textContent).toContain("s_k = 0 für alle k, und 3^w bleibt Text");
    window.close();
  });

  // Gemini Flash-Lite marks the right options of a multiple-choice question
  // this way, in a list and beside bold text.
  it("typesets a check mark written as $\\checkmark$ in a list item", () => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    window.injectMarkdown(answer, String.raw`* $\checkmark$ **Unions are strong:** they cover most workers.
* $\times$ Taxes are low.`);
    const marks = answer.querySelectorAll("li .katex");
    expect(marks).toHaveLength(2);
    expect(answer.querySelector(".katex-error")).toBeNull();
    expect([...marks].map(mark => mark.querySelector("annotation").textContent)).toEqual([String.raw`\checkmark`, String.raw`\times`]);
    expect(marks[0].querySelector(".katex-html").textContent).toBe("✓");
    expect(answer.querySelector("li strong").textContent).toBe("Unions are strong:");
    expect(answer.textContent).not.toContain("$");
    window.close();
  });

  it("keeps code literal and renders ordinary Markdown and currency as before", () => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    const formula = screenshotFormulas[0];
    window.injectMarkdown(answer, `Titel\n=====\n\n\`\\(x_1\\)\`\n\n\`\`\`tex\n${formula}\n\`\`\`\n\n**Preis:** $100 auf $80.`);
    expect(answer.querySelectorAll(".katex")).toHaveLength(0);
    expect(answer.querySelector("h1").textContent).toBe("Titel");
    expect(answer.querySelector("pre code").textContent.trim()).toBe(formula);
    expect(answer.textContent).toContain("Preis: $100 auf $80.");
    window.close();
  });
});

// Das macht marked mit dem vorbereiteten Text: ein Backslash vor einem
// ASCII-Satzzeichen ist ein Escape und verschwindet (CommonMark).
const MARKDOWN_ESCAPE_RE = /\\([!-/:-@[-`{-~])/g;
const throughMarkdown = (value) => value.replace(MARKDOWN_ESCAPE_RE, "$1");

function boot() {
  const { window, document } = loadScripts(["static/js/math-render.js"]);
  return { window, document, math: window.ConsensusMath };
}

describe("ConsensusMath.prepareMarkdown", () => {
  let math;
  beforeEach(() => {
    math = boot().math;
  });

  it("laesst die Escapes einer Formel den Markdown-Pass ueberleben", () => {
    const source = String.raw`Also \(6{,}7 / 5{,}7 - 1 \approx 17{,}5\%\).`;
    expect(throughMarkdown(math.prepareMarkdown(source))).toBe(source);
  });

  it("braucht fuer offene Klammern und Formeln ohne Ende nur ihre Laenge", () => {
    // Jede dieser Eingaben hielt den Tab mit einem Muster, das alle
    // Aufteilungen durchprobiert, sekunden- bis minutenlang an.
    const started = performance.now();
    math.prepareMarkdown("a [" + " ".repeat(20000) + "x");
    math.prepareMarkdown("a [ x" + (" ".repeat(200) + "y").repeat(100));
    math.prepareMarkdown(String.raw`\[ x `.repeat(50000));
    math.prepareMarkdown(String.raw`\( \begin{align} `.repeat(20000));
    // Hoch- und Tiefstellungen ohne Basis oder ohne Ende, und ein langes
    // Wort ohne Leerzeichen: jede Stelle suchte bis zum Zeilen- oder Wortende.
    math.prepareMarkdown("x)^{a}".repeat(12000));
    math.prepareMarkdown("x_{".repeat(12000));
    math.prepareMarkdown("a_{b}" + "y".repeat(40000));
    expect(performance.now() - started).toBeLessThan(2000);

    const source = String.raw`$$a$$ \[ b \] \( open \begin{align*} c_1 \end{align} \begin{CD} d_2`;
    expect(math.stripMath(source)).toBe(String.raw`    \( open   \begin{CD} d_2`);
    expect(math.stripMath(String.raw`\begin{gather} x \end{gather*} y \end{gather}`))
      .toBe(String.raw`  y \end{gather}`);
  });

  it("macht aus $...$ die von KaTeX erkannte Form", () => {
    const source = String.raw`Also $6{,}7 / 5{,}7 - 1 \approx 17{,}5\%$.`;
    expect(throughMarkdown(math.prepareMarkdown(source))).toBe(
      String.raw`Also \(6{,}7 / 5{,}7 - 1 \approx 17{,}5\%\).`
    );
  });

  it("setzt schlichte Formeln ohne LaTeX-Befehl, Dezimalkomma ohne Luecke", () => {
    const source = "Mit $K = 200.000$, $i=3,6$, $n$ und $f(x)$ sowie $240$ Raten ($R$).";
    expect(throughMarkdown(math.prepareMarkdown(source))).toBe(
      "Mit \\(K = 200.000\\), \\(i=3{,}6\\), \\(n\\) und \\(f(x)\\) sowie \\(240\\) Raten (\\(R\\))."
    );
  });

  it.each([
    "Es kostet $5, $6 oder 7$ je Stueck.",
    "Zwischen $5-$10 und US$ 20, also $3M/$4M.",
    "Preise in $/l und $/m sowie $HOME$ und $plain$.",
    "Von $5 a bis $6 b, dazu $1, $2 und $ allein.",
  ])("laesst Betraege und Woerter in Ruhe: %s", (source) => {
    expect(math.prepareMarkdown(source)).toBe(source);
  });

  it("laesst Betraege in Ruhe, auch wenn zwei davon nebeneinander stehen", () => {
    const source = "Anthropic erzielte 5,7 Mrd. $ in Q1 gegenueber 6,7 Mrd. $ in Q2.";
    expect(math.prepareMarkdown(source)).toBe(source);
  });

  it("verlangt Formelinhalt direkt vor dem schliessenden $", () => {
    // Vor dem Schluss-$ steht weder Leerraum noch ein Backslash: weder der
    // TeX-Zeilenumbruch "\\" noch ein escaptes Leerzeichen beendet eine Formel.
    for (const source of [
      String.raw`Wert $x^2 $ hier`,
      "Wert $x^2\t$ hier",
      String.raw`Zeile $a_1 \\$ weiter`,
      String.raw`Zeile $a_1\ $ weiter`,
    ]) {
      expect(math.prepareMarkdown(source)).toBe(source);
    }
    // Ein escaptes Zeichen darf die Formel beenden, "\\" mittendrin auch.
    expect(math.stripMath(String.raw`Rate $17{,}5\%$ und $a \\ b^2$ hier`))
      .toBe("Rate   und   hier");
    expect(math.stripMath(String.raw`Kurs $x^2\$$ hier`)).toBe("Kurs   hier");
  });

  it("haelt einen Preisvergleich fuer Text, keine Formel", () => {
    const source = "Der Preis fiel von $100 auf $80.";
    expect(math.prepareMarkdown(source)).toBe(source);
  });

  it("schuetzt Indizes vor der Kursivschrift", () => {
    const source = String.raw`Es gilt $x_1 + x_2 = y^2$.`;
    // Vor dem Markdown-Pass sind die Unterstriche escapt, danach stehen sie
    // wieder als Notation da - kursiv wird nichts.
    expect(math.prepareMarkdown(source)).toContain("x\\_1");
    expect(throughMarkdown(math.prepareMarkdown(source))).toBe(
      String.raw`Es gilt \(x_1 + x_2 = y^2\).`
    );
  });

  it("fasst Code nicht an", () => {
    const source = "Nutze `const cost = $total * 2` im Skript.";
    expect(math.prepareMarkdown(source)).toBe(source);
  });

  // Markdown kennt auch ~~~ als Zaun: der Code darin zeigte und kopierte
  // sonst zusaetzliche Backslashes ("\\\(\\d\+\\\)").
  it("fasst auch einen Codeblock mit ~~~ nicht an", () => {
    const source = '~~~python\nre.compile(r"\\(\\d+\\)")\nx = a_{i} + $y^2$\n~~~\n\nDanach $x^2$.';
    const prepared = math.prepareMarkdown(source);
    expect(prepared.slice(0, prepared.indexOf("Danach"))).toBe(source.slice(0, source.indexOf("Danach")));
    expect(throughMarkdown(prepared)).toContain(String.raw`Danach \(x^2\).`);
  });

  it("laesst $$-Bloecke unveraendert durch", () => {
    const source = "$$\\frac{a}{b}$$";
    expect(throughMarkdown(math.prepareMarkdown(source))).toBe(source);
  });

  it.each([
    ["Zeit O(2^{εn}) laeuft", String.raw`Zeit O(\(2^{εn}\)) laeuft`],
    ["in 2^{n^{o(1)}}.", String.raw`in \(2^{n^{o(1)}}\).`],
    ["Wert (n+1)^{2} und f(x)^{2}", String.raw`Wert \((n+1)^{2}\) und \(f(x)^{2}\)`],
    ["mit x_i^{2} und x_{i}^2", String.raw`mit \(x_i^{2}\) und \(x_{i}^2\)`],
    [String.raw`Summe \sum_{i=1}^{n} a_i`, String.raw`Summe \(\sum_{i=1}^{n}\) a_i`],
    ["auf **2^{o(n)}**-Niveau", String.raw`auf **\(2^{o(n)}\)**-Niveau`],
  ])("setzt blanke TeX-Indizes als Formel: %s", (source, expected) => {
    expect(throughMarkdown(math.prepareMarkdown(source))).toBe(expected);
  });

  it.each([
    "O(n^2) und s_k = 0 und 3^w",
    "Die Option max_tokens und _kursiv_ bleiben Text.",
    String.raw`Ein escaptes \^{x} und ein Dach ^{x} ohne Basis.`,
    "Noch offen: 2^{o(n)",
    "Siehe https://example.org/a_{b}/x^{2} oder [Doku](https://x.y/s_{k}) oder a_{b}@example.org.",
    "Nutze `x^{2}` im Code.",
  ])("laesst Text ohne vollstaendige TeX-Klammer stehen: %s", (source) => {
    expect(math.prepareMarkdown(source)).toBe(source);
  });

  it("behaelt ein einzelnes \\( ausserhalb einer Formel sichtbar", () => {
    expect(throughMarkdown(math.prepareMarkdown(String.raw`Rest \( ohne Ende`))).toBe(
      String.raw`Rest \( ohne Ende`
    );
  });
});

describe("ConsensusMath.stripMath", () => {
  let math;
  beforeEach(() => {
    math = boot().math;
  });

  it("liefert den Satz ohne Formel - so, wie ihn das DOM zeigt", () => {
    expect(
      math.stripMath(String.raw`Der Zuwachs betraegt \(17{,}5\%\) gegenueber Q1.`)
    ).toBe("Der Zuwachs betraegt   gegenueber Q1.");
  });

  it("erkennt auch die Dollar-Schreibweise", () => {
    expect(math.stripMath(String.raw`Der Zuwachs betraegt $17{,}5\%$.`)).toBe(
      "Der Zuwachs betraegt  ."
    );
  });

  it("laesst auch blanke TeX-Indizes weg, die als Formel gesetzt werden", () => {
    expect(math.stripMath("3-SAT laeuft nicht in O(2^{εn}).")).toBe("3-SAT laeuft nicht in O( ).");
  });

  it("meldet mit \"\", dass gar keine Formel drin war", () => {
    expect(math.stripMath("6,7 Mrd. $ in Q1 gegenueber 6,7 Mrd. $ in Q2.")).toBe("");
  });
});

describe("ConsensusMath.wrapBareLatex", () => {
  let math;
  beforeEach(() => {
    math = boot().math;
  });

  it("erkennt den Anker einer abgesetzten Formel aus einem alten Lauf", () => {
    expect(math.wrapBareLatex(String.raw`6{,}7 / 5{,}7 - 1 \approx 17{,}5\%`)).toBe(
      String.raw`\(6{,}7 / 5{,}7 - 1 \approx 17{,}5\%\)`
    );
  });

  it("laesst jeden Anker mit gewoehnlichem Text in Ruhe", () => {
    const claims = [
      "$ ARR = annualisiertes aktuelles Umsatztempo im spaeteren Zeitraum",
      "Die haeufig genannten mehr als 40 Mrd.",
      "Der Zuwachs betraegt 17,5 % gegenueber Q1.",
      String.raw`Also \(17{,}5\%\) mehr.`,
      "2026-08-20"
    ];
    claims.forEach((claim) => expect(math.wrapBareLatex(claim)).toBe(""));
  });
});

// Die Formel kommt vom Modell. Was sie an Tinte ausserhalb ihres Platzes
// malt (abgesenkte \rule unter \smash, \mathllap, negatives \kern),
// laege ueber anderen Turns, dem Composer oder dem Rahmen einer Share-Seite.
describe("eine Formel malt nur, wo sie steht", () => {
  it("deckelt jede Groesse, die eine Formel angibt", () => {
    const { window, document } = bootRenderPipeline();
    const answer = document.getElementById("answer");
    window.injectMarkdown(answer, String.raw`Ein Kasten \(\rule{300em}{300em}\) und \(\hspace{80em}x\).`);
    expect(answer.querySelectorAll(".katex")).toHaveLength(2);
    // Was gezeichnet wird, nicht die Quelle, die MathML fuer Screenreader behaelt.
    const drawn = [...answer.querySelectorAll(".katex-html [style]")].map((node) => node.getAttribute("style")).join(";");
    expect(drawn).toMatch(/border-right-width:\s*10em/);
    expect(drawn).toMatch(/margin-right:\s*10em/);
    expect(drawn).not.toMatch(/(?<![\d.])(300|80)em/);
    window.close();
  });

  it("beschneidet jedes Stueck einer Formel in App und auf den oeffentlichen Seiten", () => {
    const css = readFileSync(path.join(ROOT, "static/css/math.css"), "utf8");
    expect(css).toMatch(/\.katex \.katex-base,\s*\.katex \.katex-tag\s*\{[^}]*\bclip-path:\s*inset\(-0\.5em\)/);
    expect(readFileSync(path.join(ROOT, "static/style.css"), "utf8")).toContain("@import url('./css/math.css');");
    expect(readFileSync(path.join(ROOT, "static/css/public-pages.css"), "utf8")).toContain("@import url('./math.css');");
  });
});

describe("ConsensusMath.render", () => {
  it("uebergibt auch $...$ als echten KaTeX-Ausdruck", () => {
    const { window, document, math } = boot();
    const seen = [];
    window.renderMathInElement = (root) => seen.push(root.textContent);
    const box = document.createElement("div");
    box.textContent = String.raw`Also $6{,}7 / 5{,}7 - 1 \approx 17{,}5\%$.`;
    document.body.appendChild(box);

    math.render(box);

    expect(seen).toEqual([
      String.raw`Also \(6{,}7 / 5{,}7 - 1 \approx 17{,}5\%\).`
    ]);
  });

  it("setzt blanke TeX-Indizes auch im fertigen HTML der Share-Seiten", () => {
    const { window, document, math } = boot();
    const seen = [];
    window.renderMathInElement = (root) => seen.push(root.textContent);
    const box = document.createElement("div");
    box.innerHTML = "<p>Zeit O(2^{εn}), <code>x^{2}</code></p>";
    document.body.appendChild(box);

    math.render(box);
    math.render(box);

    expect(seen).toEqual([String.raw`Zeit O(\(2^{εn}\)), x^{2}`, String.raw`Zeit O(\(2^{εn}\)), x^{2}`]);
  });

  it("fasst Betraege im fertigen DOM nicht an", () => {
    const { window, document, math } = boot();
    window.renderMathInElement = () => {};
    const box = document.createElement("div");
    const text = "6,7 Mrd. $ in Q1 gegenueber 6,7 Mrd. $ in Q2.";
    box.textContent = text;
    document.body.appendChild(box);

    math.render(box);

    expect(box.textContent).toBe(text);
  });
});

// Oeffentliche Seiten ohne Formel binden KaTeX nicht ein
// (partials/katex.html). Uebersieht der Server eine Formel, laedt
// math-render.js die Dateien aus dem Meta-Tag nach und setzt danach.
describe("ConsensusMath.render ohne geladenes KaTeX", () => {
  function bootWithMeta() {
    return loadScripts(["static/js/math-render.js"], {
      before(window) {
        const meta = window.document.createElement("meta");
        meta.name = "katex-assets";
        meta.dataset.css = "/static/vendor/katex.min.css?v=1";
        meta.dataset.js = "/static/vendor/katex.min.js?v=1";
        meta.dataset.autoRender = "/static/vendor/auto-render.min.js?v=1";
        window.document.head.appendChild(meta);
      },
    });
  }

  function addedAssets(document) {
    return Array.from(document.head.querySelectorAll("link[href], script[src]"));
  }

  it("laedt KaTeX bei einer Formel einmal nach und setzt dann alle wartenden Bloecke", async () => {
    const { window, document } = bootWithMeta();
    const first = document.createElement("p");
    first.textContent = "Inline $x^2$ here.";
    const second = document.createElement("p");
    second.textContent = String.raw`\[ a+b \]`;
    document.body.append(first, second);

    window.ConsensusMath.render(first);
    window.ConsensusMath.render(second);

    const assets = addedAssets(document);
    expect(assets.map((el) => el.getAttribute("href") || el.getAttribute("src"))).toEqual([
      "/static/vendor/katex.min.css?v=1",
      "/static/vendor/katex.min.js?v=1",
      "/static/vendor/auto-render.min.js?v=1",
    ]);
    // Reihenfolge der Ausfuehrung wie bei <script defer>: katex vor auto-render.
    expect(assets.slice(1).every((el) => el.async === false)).toBe(true);

    const seen = [];
    window.renderMathInElement = (root) => seen.push(root);
    assets.forEach((el) => el.dispatchEvent(new window.Event("load")));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(seen).toEqual([first, second]);
  });

  it("laedt nichts fuer Text ohne Formel", () => {
    const { document, window } = bootWithMeta();
    const box = document.createElement("p");
    box.textContent = "6,7 Mrd. $ in Q1, a_b und c^d.";
    document.body.appendChild(box);

    window.ConsensusMath.render(box);

    expect(addedAssets(document)).toEqual([]);
  });

  it("ohne Meta-Tag bleibt es beim bisherigen Verhalten", () => {
    const { document, window } = boot();
    const box = document.createElement("p");
    box.textContent = String.raw`\(x\)`;
    document.body.appendChild(box);

    window.ConsensusMath.render(box);

    expect(addedAssets(document)).toEqual([]);
  });
});
