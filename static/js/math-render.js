// =====================================================================
// math-render.js
// Gemeinsame LaTeX-Darstellung fuer App- und Share-Seiten.
// KaTeX + auto-render werden davor aus static/vendor geladen; auf
// oeffentlichen Seiten nur bei einer Formel, sonst bei Bedarf von hier.
// Export: window.ConsensusMath.{prepareMarkdown,outsideMath,stripMath,wrapBareLatex,openingAt,warm,render}.
// =====================================================================

(function initConsensusMath() {
  "use strict";

  // "$$" fehlt: KaTeX naehme jedes Paar davon, auch zwei Preisklassen. Eine
  // Formel in "$$" bringt normalizeDollarMath vorher auf "\[...\]".
  const delimiters = [
    { left: "\\(", right: "\\)", display: false },
    { left: "\\begin{equation}", right: "\\end{equation}", display: true },
    { left: "\\begin{align}", right: "\\end{align}", display: true },
    { left: "\\begin{alignat}", right: "\\end{alignat}", display: true },
    { left: "\\begin{gather}", right: "\\end{gather}", display: true },
    { left: "\\begin{CD}", right: "\\end{CD}", display: true },
    { left: "\\[", right: "\\]", display: true }
  ];

  // Zusammenhaengende Formelabschnitte in den von KaTeX erkannten Formen.
  // Anfang und Ende werden getrennt gesucht: ein einziges Muster mit
  // "[\s\S]*?" dazwischen liest von jedem Anfang ohne Ende wieder bis zum
  // Schluss des Textes, viele offene "\[" hielten die Seite sekundenlang an.
  const MATH_OPEN_RE =
    /\$\$+|\\\[|\\\(|\\begin\{(equation|align|alignat|gather|CD)\*?\}/g;
  const MATH_CLOSE = { "\\[": "\\]", "\\(": "\\)" };

  // "$$" ist auch eine Preisklasse ("| Osteria | $$ | Pasta |", "($$$)").
  // Drei und mehr Dollarzeichen sind nie ein Trenner, und zwischen zweien
  // steht nur dann eine Formel, wenn der Inhalt wie eine beginnt, keine
  // Tabellenzelle, keinen Absatz und keinen Fliesstext traegt. Ein
  // LaTeX-Befehl weist sie aus. app/core/math_assets.py liest dasselbe.
  const TEX_COMMAND_RE = /\\[A-Za-z]/;
  const TEXT_START_RE = /^[),.;:!?–—]/;
  const FORMULA_START_RE = /^[\p{L}\p{N}(+\-−|[{√∑∫∏∂∇∀∃¬∞]/u;
  const TEXT_INSIDE_RE = /^\|\s|\s\|$|[(–—]$|(?:^|[^\\])\$|\*\*|[`€£¥]|\n[ \t]*\n|\n[ \t]*[-*+•] +\p{L}{3}|\p{L}{2}\s+\p{L}{2}/u;
  const FORMULA_SIGNAL_RE = /[\p{L}\p{N})\]}][\^_][\p{L}\p{N}{(+\-−]|[=<>≤≥≠≈]/u;

  function isDisplayMath(body) {
    const inner = body.trim();
    if (TEXT_START_RE.test(inner)) return false;
    if (TEX_COMMAND_RE.test(inner)) return true;
    if (!FORMULA_START_RE.test(inner) || !/[\p{L}\p{N}]/u.test(inner) || TEXT_INSIDE_RE.test(inner)) return false;
    return FORMULA_SIGNAL_RE.test(inner) || !/\p{L}{3}|^\p{Ll}{2}$/u.test(inner);
  }

  // Das naechste "$$", an das kein drittes Dollarzeichen grenzt.
  function dollarClose(text, from) {
    for (let at = text.indexOf("$$", from); at >= 0; at = text.indexOf("$$", at)) {
      const start = at;
      while (text[at] === "$") at++;
      if (at - start === 2) return at;
    }
    return -1;
  }

  // Ende der Formel, -1 ohne Ende, 0 fuer ein Paar, das keine ist.
  function mathSpanEnd(text, kind, isEnvironment, from) {
    if (kind[0] === "$") {
      const end = dollarClose(text, from);
      return end < 0 || isDisplayMath(text.slice(from, end - 2)) ? end : 0;
    }
    if (!isEnvironment) {
      const found = text.indexOf(MATH_CLOSE[kind], from);
      return found < 0 ? -1 : found + MATH_CLOSE[kind].length;
    }
    const plain = text.indexOf("\\end{" + kind + "}", from);
    const starred = text.indexOf("\\end{" + kind + "*}", from);
    if (plain < 0 && starred < 0) return -1;
    if (starred < 0 || (plain >= 0 && plain < starred)) {
      return plain + kind.length + 6;
    }
    return starred + kind.length + 7;
  }

  // Inline-Math als "$...$" ist die Schreibweise, die die Modelle am
  // haeufigsten liefern - KaTeX kennt sie ab Werk NICHT, und genau dasselbe
  // Zeichen steht in denselben Antworten als Waehrung ("6,7 Mrd. $ in Q1
  // gegenueber 6,7 Mrd. $ in Q2"). Wer "$" einfach als Trennzeichen
  // registriert, macht aus dem Text zwischen zwei Betraegen eine Formel.
  // Erkannt wird deshalb nur ein Paar, das eindeutig Formel ist: der Inhalt
  // liegt ohne Leerzeichen an beiden Dollarzeichen an, bleibt in einer Zeile,
  // ist kurz und traegt ein LaTeX-Signal (\befehl, ^, _, {}) oder ist eine
  // schlichte Formel (SIMPLE_MATH_RE).
  // Das letzte Zeichen vor dem schliessenden "$" ist weder Leerraum noch
  // Backslash: dafuer steht ein eigenes Schlusselement, kein Lookbehind -
  // Safari/iOS unter 16.4 kann Lookbehind nicht parsen und verwirft dann das
  // ganze App-Bundle (tests/js/frontend-syntax.test.mjs haelt das fest).
  const DOLLAR_INLINE_RE =
    /(^|[^\\$\w])\$(?!\s)((?:[^$\n\\]|\\[^\n])*?(?:[^$\s\\]|\\[^\s\\]))\$(?![\w$])/g;
  const LATEX_SIGNAL_RE = /\\[A-Za-z]|[\^_{}]/;
  // "$K$", "$n = 240$", "$f(x)$", "$1.170,22$": nur einzelne Buchstaben,
  // Zahlen und Rechenzeichen, dazu ein Buchstabe, ein Vergleich oder eine
  // reine Zahl. Ein Wort oder "$5 - $" bleibt Text. app/core/math_assets.py
  // traegt dasselbe Muster.
  const SIMPLE_MATH_RE = /^(?!.*[A-Za-z\u0391-\u03a9\u03b1-\u03c9]{2})(?=[^A-Za-z\u0391-\u03a9\u03b1-\u03c9=<>]*[A-Za-z\u0391-\u03a9\u03b1-\u03c9=<>]|\d[\d.,]*$)[A-Za-z\u0391-\u03a9\u03b1-\u03c9\d(+\-−|[](?:[A-Za-z\u0391-\u03a9\u03b1-\u03c9\d .,:;()+\-−*\/=<>≤≥≠≈±·×|'!∈∞[\]]*[A-Za-z\u0391-\u03a9\u03b1-\u03c9\d)\]|'!∞])?$/;
  const MAX_INLINE_MATH_CHARS = 200;

  function isInlineMath(body) {
    return body.length <= MAX_INLINE_MATH_CHARS && (LATEX_SIGNAL_RE.test(body) || SIMPLE_MATH_RE.test(body));
  }

  // In TeX trennt das Komma: "3,6" stuende als "3, 6" da.
  function decimalCommas(body) {
    return LATEX_SIGNAL_RE.test(body) ? body : body.replace(/(\d),(?=\d)/g, "$1{,}");
  }

  function dollarInlineToParens(text) {
    return String(text).replace(
      DOLLAR_INLINE_RE,
      function (match, before, body) {
        if (!isInlineMath(body)) return match;
        return before + "\\(" + decimalCommas(body) + "\\)";
      }
    );
  }

  // Manche Modelle lassen die Backslashes von "\[ ... \]" weg und schreiben
  // "[ P(\text{a}\mid b) = \frac12. ]" - im Text stand dann die Formel als
  // Quelltext in eckigen Klammern. Als abgesetzte Formel gilt nur ein Paar,
  // das innen an beiden Klammern Leerraum hat, einen \befehl enthaelt, keine
  // Leerzeile ueberspannt und kein Link/Quellenverweis ist ("[S1]", "[x](url)").
  // Der Leerraum innen gehoert allein den Klammern, der Inhalt beginnt und
  // endet auf einem sichtbaren Zeichen: darf auch er mit Leerraum beginnen
  // oder enden, probiert "[" vor vielen Leerzeichen ohne "]" jede Aufteilung
  // dieser Leerzeichen durch und der Tab steht.
  const BARE_DISPLAY_RE =
    /(^|[^\\\]\w])\[(\s+)(?=[^\s[\]])((?:[^[\]\n]|\n(?![ \t]*\n))*?[^\s[\]])(\s+)\](?![(\[:])/g;
  const MAX_DISPLAY_MATH_CHARS = 2000;

  function bareBracketsToDisplay(text) {
    return String(text).replace(
      BARE_DISPLAY_RE,
      function (match, before, open, body, close) {
        if (body.length > MAX_DISPLAY_MATH_CHARS) return match;
        if (!/\\[A-Za-z]/.test(body)) return match;
        return before + "\\[" + open + body + close + "\\]";
      }
    );
  }

  // Manche Modelle schreiben Formeln ganz ohne Trennzeichen: "O(2^{\epsilon n})",
  // "2^{n^{o(1)}}", "s_{k}" (DeepSeek V4.1 Flash, 2026-10-31) - im Text
  // standen dann Klammern und Dach als Quelltext. Ein Exponent oder Index in
  // TeX-Klammern kommt in normalem Text nicht vor; als Formel gilt deshalb
  // nur eine Kette aus Basis und Hoch-/Tiefstellungen, in der mindestens ein
  // "^{...}" oder "_{...}" steckt. Blankes "n^2" oder "s_k" bleibt Text: es
  // liest sich auch so, und "_" steht in Bezeichnern ("max_tokens"). Woerter
  // mit Adresse ("://", "](", "@") bleiben unangetastet.
  const BARE_SCRIPT_RE = /[\^_]\{/g;
  // Woerter einzeln pruefen: ein Muster "\S*(?:...)\S*" probiert in einem
  // langen Wort ohne Adresse jeden Anfang bis zum Wortende durch.
  const WORD_RE = /\S+/g;
  const ADDRESS_RE = /:\/\/|\]\(|@/;
  const BASE_CHAR_RE = /[\p{L}\p{N}]/u;
  const SCRIPT_TOKEN_RE = /^(?:-?\d+|[\p{L}\p{N}])/u;

  // Ende der geschweiften Klammer, die bei "open" beginnt, in derselben Zeile.
  // Diese und die Suche nach der oeffnenden runden Klammer gehen nur so weit,
  // wie eine Kette lang sein darf: eine laengere verwirft wrapScriptChains
  // ohnehin, und eine Suche bis zum Zeilenrand bei jeder Fundstelle hielt
  // eine lange Zeile quadratisch lange an.
  function closingBrace(text, open) {
    let depth = 0;
    const last = Math.min(text.length, open + MAX_INLINE_MATH_CHARS + 1);
    for (let i = open; i < last && text[i] !== "\n"; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) return i + 1;
    }
    return -1;
  }

  function openingParen(text, close, floor) {
    let depth = 0;
    const first = Math.max(floor, close - MAX_INLINE_MATH_CHARS);
    for (let i = close; i >= first && text[i] !== "\n"; i--) {
      if (text[i] === ")") depth++;
      else if (text[i] === "(" && --depth === 0) return i;
    }
    return -1;
  }

  // Basis vor dem ersten Hoch-/Tiefzeichen: ein Wort ("2", "log", "\sum"),
  // eine Klammer ("(n+1)", "f(x)") und davor stehende blanke Indizes
  // ("x_i^{2}"). -1, wenn keine Basis davorsteht.
  function scriptBase(text, at, floor) {
    let base = -1;
    let start = at;
    for (;;) {
      let i = start;
      if (text[i - 1] === ")") {
        i = openingParen(text, i - 1, floor);
        if (i < 0) return base;
      }
      const wordEnd = i;
      while (i > floor && BASE_CHAR_RE.test(text[i - 1])) i--;
      if (i < wordEnd && i > floor && text[i - 1] === "\\") i--;
      if (i === start) return base;
      base = i;
      if ((text[i - 1] !== "^" && text[i - 1] !== "_") || i - 1 <= floor) return base;
      start = i - 1;
    }
  }

  // Ende der Kette ab "at": "^{...}", "_{...}", "^2", "^-3", "_i" in Folge.
  function scriptChainEnd(text, at) {
    let end = at;
    while (text[end] === "^" || text[end] === "_") {
      let next;
      if (text[end + 1] === "{") {
        next = closingBrace(text, end + 1);
      } else {
        const token = SCRIPT_TOKEN_RE.exec(text.slice(end + 1, end + 12));
        next = token ? end + 1 + token[0].length : -1;
      }
      if (next < 0) break;
      end = next;
    }
    return end;
  }

  function wrapScriptChains(text) {
    let out = "";
    let cursor = 0;
    let match;
    BARE_SCRIPT_RE.lastIndex = 0;
    while ((match = BARE_SCRIPT_RE.exec(text)) !== null) {
      const start = scriptBase(text, match.index, cursor);
      if (start < 0) continue;
      const end = scriptChainEnd(text, match.index);
      if (end === match.index || end - start > MAX_INLINE_MATH_CHARS) continue;
      out += text.slice(cursor, start) + "\\(" + text.slice(start, end) + "\\)";
      cursor = end;
      BARE_SCRIPT_RE.lastIndex = end;
    }
    return out + text.slice(cursor);
  }

  function bareScriptsToInline(text) {
    const source = String(text);
    if (!/[\^_]\{/.test(source)) return source;
    let out = "";
    let cursor = 0;
    let match;
    WORD_RE.lastIndex = 0;
    while ((match = WORD_RE.exec(source)) !== null) {
      if (!ADDRESS_RE.test(match[0])) continue;
      out += wrapScriptChains(source.slice(cursor, match.index)) + match[0];
      cursor = match.index + match[0].length;
    }
    return out + wrapScriptChains(source.slice(cursor));
  }

  function keepMath(math) { return math; }

  function toKatexDelimiters(text) {
    return withMathSegments(
      bareBracketsToDisplay(dollarInlineToParens(text)),
      keepMath,
      bareScriptsToInline
    );
  }

  // Innerhalb einer Formel ist Markdown kein Markup, sondern Notation.
  // Markdown frisst aber jeden Backslash vor einem Satzzeichen: aus
  // "17{,}5\%" wird "17{,}5%" - und das Prozentzeichen leitet in TeX einen
  // Kommentar ein. Die Formel verlor also stillschweigend ihr Ergebnis.
  // Ein verdoppelter Backslash ueberlebt den Markdown-Pass als einer;
  // Alle ASCII-Satzzeichen schuetzen: ein alleinstehendes "=" macht sonst
  // die vorige Formelzeile zur Setext-Ueberschrift. Auch Listen, Tabellen,
  // Links und HTML duerfen einen Formelabschnitt nicht in DOM-Knoten teilen.
  function escapeMathSegment(segment) {
    return segment.replace(/[!-/:-@\x5b-\x60{-~]/g, "\\$&");
  }

  function prepareMarkdown(markdown) {
    // Code bleibt unangetastet: dort ist "$" ein Zeichen und kein Trenner.
    // Markdown zaeunt Code mit ``` und mit ~~~ ein.
    const codeSegments = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g;
    return String(markdown || "")
      .split(codeSegments)
      .map(function (part, index) {
        if (index % 2) return part;
        // Erst die Dollar-Schreibweise auf die KaTeX-Form bringen, dann alle
        // Formelabschnitte gegen den Markdown-Pass schuetzen. Was ausserhalb
        // einer Formel steht, behaelt die alte, konservative Behandlung:
        // ein einzelnes "\(" bleibt sichtbar, statt zu "(" zu verkuemmern.
        return withMathSegments(
          toKatexDelimiters(part),
          escapeMathSegment,
          function (plain) { return plain.replace(/\\([\[\]()])/g, "\\\\$1"); }
        );
      })
      .join("");
  }

  function withMathSegments(text, onMath, onPlain) {
    let out = "";
    let cursor = 0;
    let opening;
    // Fehlt einer Art ab hier das Ende, fehlt es auch jedem spaeteren Anfang.
    const unclosed = {};
    MATH_OPEN_RE.lastIndex = 0;
    while ((opening = MATH_OPEN_RE.exec(text)) !== null) {
      const kind = opening[1] || opening[0];
      if (kind.startsWith("$$$")) continue;
      const end = unclosed[kind]
        ? -1
        : mathSpanEnd(text, kind, Boolean(opening[1]), MATH_OPEN_RE.lastIndex);
      // Das zweite "$$" eines verworfenen Paars kann selbst eine Formel oeffnen.
      if (end === 0) continue;
      if (end < 0) {
        unclosed[kind] = true;
        MATH_OPEN_RE.lastIndex = opening.index + (kind === "$$" ? 2 : 1);
        continue;
      }
      out += onPlain(text.slice(cursor, opening.index))
        + onMath(text.slice(opening.index, end));
      cursor = end;
      MATH_OPEN_RE.lastIndex = end;
    }
    return out + onPlain(text.slice(cursor));
  }

  // Wo ein Text eine Formel traegt, fuer alles, was den Text darum herum
  // umschreibt: "[0, 1]" in "$x \in [0, 1]$" ist ein Intervall, keine Quelle
  // (sources.js). Erst die begrenzten Formeln, dazwischen die "$...$"-Paare,
  // wie formula_spans in app/core/math_assets.py sie liest. Der Text wird
  // dabei nicht auf die KaTeX-Form gebracht: was beide Rueckrufe
  // zurueckgeben, steht an der Stelle ihres Stuecks.
  function outsideMath(text, onPlain, onMath) {
    const math = onMath || keepMath;
    return withMathSegments(String(text || ""), math, function (plain) {
      let out = "";
      let cursor = 0;
      let match;
      DOLLAR_INLINE_RE.lastIndex = 0;
      while ((match = DOLLAR_INLINE_RE.exec(plain)) !== null) {
        if (!isInlineMath(match[2])) continue;
        const start = match.index + match[1].length;
        const end = match.index + match[0].length;
        out += onPlain(plain.slice(cursor, start)) + math(plain.slice(start, end));
        cursor = end;
      }
      return out + onPlain(plain.slice(cursor));
    });
  }

  // Eine gerenderte Formel ist im DOM ein .katex-Block und damit fuer jede
  // Textsuche unsichtbar. Der gespeicherte Anker traegt dagegen den
  // LaTeX-QUELLTEXT - ein Satz mit Formel fand seine Stelle im Konsens
  // deshalb nie und landete samt Rohtext in der Key-claims-Liste. Diese
  // Fassung laesst die Formel weg und passt damit wieder auf den sichtbaren
  // Text. "" heisst: keine Formel enthalten, es gibt nichts zu ergaenzen.
  function stripMath(value) {
    const source = String(value || "");
    const stripped = withMathSegments(
      toKatexDelimiters(source),
      function () { return " "; },
      function (plain) { return plain; }
    );
    return stripped === source ? "" : stripped;
  }

  // Ein blanker LaTeX-Ausdruck OHNE Trennzeichen. So stehen abgesetzte
  // Formeln in Ankern aus alten Laeufen: gespeichert wurde die Zeile
  // zwischen den "$$", nicht der Block - "6{,}7 / 5{,}7 - 1 \approx 17{,}5\%"
  // steht seitdem als Quelltext in der Key-claims-Liste. Nachtraeglich als
  // Formel gelesen wird das nur, wenn NICHTS ausser LaTeX darin steht: ein
  // einziges Wort gewoehnlichen Textes laesst den Anker Text bleiben.
  const LATEX_LEFTOVER_RE = /\\[A-Za-z]+|[\s\d{}[\]()^_+\-*/=<>.,:;|&~!%'"\\]/g;

  function wrapBareLatex(value) {
    const source = String(value || "").trim();
    if (!source || source.length > MAX_INLINE_MATH_CHARS) return "";
    if (source.indexOf("$") !== -1 || /\\[([]/.test(source)) return "";
    if (!LATEX_SIGNAL_RE.test(source)) return "";
    if (source.replace(LATEX_LEFTOVER_RE, "")) return "";
    return "\\(" + source + "\\)";
  }

  // Eine Formel, deren Ende der Strom noch schuldet (markdown-stream.js). Ab
  // "at" steht ein Trennzeichen: { end } nennt das Ende einer vollstaendigen
  // Formel, { open: true } heisst "kann noch eine werden", null "ist Text".
  const MAX_DISPLAY_WAIT_CHARS = 2000;
  const PLAIN_WORDS_RE = /[A-Za-zÄÖÜäöüß]{2,}\s+[A-Za-zÄÖÜäöüß]{2,}/;

  function openingAt(text, at) {
    MATH_OPEN_RE.lastIndex = at;
    const opening = MATH_OPEN_RE.exec(text);
    if (opening && opening.index === at) {
      const dollars = opening[0][0] === "$";
      if (dollars && (opening[0].length > 2 || text[at - 1] === "$")) return null;
      const end = mathSpanEnd(text, opening[1] || opening[0], Boolean(opening[1]), MATH_OPEN_RE.lastIndex);
      if (end > 0) return { end: end };
      if (end === 0) return null;
      if (dollars) {
        const begun = text.slice(at + 2).trim();
        if (TEXT_START_RE.test(begun) || (!TEX_COMMAND_RE.test(begun)
          && (/^[^\p{L}\p{N}(+\-−|[{√∑∫∏∂∇∀∃¬∞\\]/u.test(begun) || TEXT_INSIDE_RE.test(begun)))) return null;
      }
      const limit = opening[0] === "\\(" ? 2 * MAX_INLINE_MATH_CHARS : MAX_DISPLAY_WAIT_CHARS;
      return text.length - at <= limit ? { open: true } : null;
    }
    if (text[at] !== "$" || (at > 0 && /[\\$\w]/.test(text[at - 1]))) return null;
    const lineEnd = text.indexOf("\n", at);
    const line = text.slice(at, lineEnd < 0 ? text.length : lineEnd);
    DOLLAR_INLINE_RE.lastIndex = 0;
    const pair = DOLLAR_INLINE_RE.exec(line);
    if (pair && pair.index === 0 && isInlineMath(pair[2])) return { end: at + pair[0].length };
    if (lineEnd >= 0) return null;
    const rest = line.slice(1);
    if (!rest) return { open: true };
    if (rest.length > MAX_INLINE_MATH_CHARS || /^\s|(^|[^\\])\$/.test(rest)) return null;
    if (LATEX_SIGNAL_RE.test(rest)) {
      const words = rest.replace(/\\[A-Za-z]+/g, " ").replace(/\{[^{}]*\}?/g, "");
      return PLAIN_WORDS_RE.test(words) ? null : { open: true };
    }
    return /[A-Za-zÄÖÜäöüß]{2}/.test(rest) ? null : { open: true };
  }

  // Nicht jeder Weg fuehrt ueber prepareMarkdown: Share- und Topic-Seiten
  // liefern fertiges HTML vom Server, und ohne marked/DOMPurify zeigt die App
  // den Rohtext. Damit "$...$" und blanke "^{...}" auch dort eine Formel
  // werden, laeuft dieselbe konservative Erkennung noch einmal ueber die
  // fertigen Textknoten. Eine Fehlermarke von KaTeX traegt den Quelltext und
  // wuerde sonst bei jedem Durchgang erneut eingewickelt.
  const MATH_SKIP_SELECTOR = "script, style, code, pre, textarea, .katex, .katex-error";

  function bracketDollars(math) {
    return math.startsWith("$$") ? "\\[" + math.slice(2, -2) + "\\]" : math;
  }

  function normalizeDollarMath(root) {
    const doc = root.ownerDocument || document;
    const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
    const pending = [];
    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue;
      if (!value || (value.indexOf("$") === -1 && !/[\^_]\{/.test(value))) continue;
      if (node.parentElement && node.parentElement.closest(MATH_SKIP_SELECTOR)) continue;
      const converted = withMathSegments(dollarInlineToParens(value), bracketDollars, bareScriptsToInline);
      if (converted !== value) pending.push([node, converted]);
    }
    pending.forEach(function (entry) { entry[0].nodeValue = entry[1]; });
  }

  // Die Formel kommt vom Modell: \rule{300em}{300em} oder \kern300em
  // wuerden die Antwort sprengen. KaTeX deckelt damit jede angegebene
  // Groesse (in em), nur keine negative; was die an Tinte verschiebt,
  // beschneidet css/math.css.
  const MAX_SIZE_EM = 10;

  function typeset(root) {
    window.renderMathInElement(root, {
      delimiters: delimiters,
      throwOnError: false,
      trust: false,
      maxSize: MAX_SIZE_EM
    });
  }

  // Oeffentliche Seiten binden KaTeX nur ein, wenn der Server eine Formel
  // gefunden hat (partials/katex.html). Hat er eine uebersehen, nennt das
  // Meta-Tag die Dateien, und KaTeX wird hier einmal nachgeladen. Ohne
  // Meta-Tag (z. B. /app, wo KaTeX immer geladen wird) bleibt alles wie zuvor.
  const MATH_TEXT_RE = /\\\(|\\\[|\\begin\{/;
  let katexLoad = null;
  const FONTS_MS = 600;
  function loadFonts() {
    if (!document.fonts || !document.fonts.load) return undefined;
    return Promise.all(["1em KaTeX_Main", "italic 1em KaTeX_Math", "1em KaTeX_Size1", "1em KaTeX_Size2"].map(function (font) { // i18n-ignore
      return document.fonts.load(font);
    })).catch(function () {});
  }
  const waitingRoots = new Set();

  function loadKatex() {
    if (katexLoad) return katexLoad;
    const meta = document.querySelector('meta[name="katex-assets"]');
    if (!meta) return null;
    function add(tag, attrs) {
      return new Promise(function (resolve, reject) {
        const el = document.createElement(tag);
        Object.keys(attrs).forEach(function (key) { el[key] = attrs[key]; });
        el.onload = resolve;
        el.onerror = reject;
        document.head.appendChild(el);
      });
    }
    const styles = add("link", { rel: "stylesheet", href: meta.dataset.css }).catch(function () {});
    // async=false: dynamisch eingefuegte Skripte laufen sonst in
    // Ankunftsreihenfolge, auto-render braucht aber katex vorher.
    katexLoad = Promise.all([
      add("script", { src: meta.dataset.js, async: false }),
      add("script", { src: meta.dataset.autoRender, async: false })
    ]).then(function () {
      // Set in a stand-in font first, every formula changes its height once
      // more when its own arrives, and the text under it with it.
      return Promise.race([styles.then(loadFonts), new Promise(function (resolve) { setTimeout(resolve, FONTS_MS); })]);
    }).then(function () {
      waitingRoots.forEach(function (root) {
        if (root.isConnected) typeset(root);
      });
      waitingRoots.clear();
    }, function () { waitingRoots.clear(); });
    return katexLoad;
  }

  // "host": wo der Inhalt von "root" gleich steht, wenn "root" selbst nie auf
  // die Seite kommt (ein Block des Stroms, markdown-stream.js).
  function render(root, host) {
    if (!root) return;
    normalizeDollarMath(root);
    if (typeof window.renderMathInElement === "function") {
      typeset(root);
      return;
    }
    if (!MATH_TEXT_RE.test(root.textContent || "")) return;
    if (loadKatex()) waitingRoots.add(host || root);
  }

  window.ConsensusMath = {
    prepareMarkdown: prepareMarkdown,
    outsideMath: outsideMath,
    stripMath: stripMath,
    wrapBareLatex: wrapBareLatex,
    openingAt: openingAt,
    warm: function () { if (typeof window.renderMathInElement !== "function") loadKatex(); },
    render: render
  };

  document.addEventListener("DOMContentLoaded", function () {
    document.querySelectorAll("[data-math-render]").forEach(render);
  });

  // In the iPhone app the page stays for days: loaded once it is at rest, the
  // first formula of a chat is there at its own height.
  const WARM_MS = 3000;
  if (document.documentElement.classList.contains("native-app")) {
    window.addEventListener("load", function () { setTimeout(window.ConsensusMath.warm, WARM_MS); });
  }
})();
