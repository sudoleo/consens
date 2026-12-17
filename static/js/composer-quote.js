// =====================================================================
// composer-quote.js
// "Ask about this": ein markierter Abschnitt aus einer Antwort wandert als
// sichtbares Zitat in den Composer und geht beim Senden als Markdown-
// Blockzitat VOR der getippten Frage raus.
//
// Warum eine eigene Flaeche statt Text im Feld: das Zitat ist Kontext, keine
// Frage. Als "> ..."-Text im Textfeld haette man es beim Weitertippen im Weg,
// muesste es von Hand wieder loeschen und saehe nicht, wo das Zitat endet und
// die eigene Frage anfaengt. Hier steht es ueber dem Feld, ist mit einem Klick
// weg, und der Composer bleibt beim Tippen die eine Zeile, die er sein soll.
//
// Der Lauf selbst kennt kein Zitat: compose() setzt es der Frage voran, und ab
// da ist es Teil der Frage — Thread-Kopf, Bookmark, Chat-Kontext und die
// Modelle sehen genau einen Text. Deshalb setzen es nur die Sendewege
// (query-send.js, agent-chat.js) ein; die Anzeige einer gesendeten Nachricht
// trennt es mit split() wieder ab.
// Exporte: window.App.quote.{set,clear,text,has,compose,split,format,
//          focusComposer,element}
// =====================================================================

(function () {
  "use strict";

  window.App = window.App || {};

  // Ein Zitat ist ein Beleg, kein Anhang: laenger als ein paar Absaetze waere
  // es die Frage selbst und wuerde das Wortlimit des Laufs auffressen.
  const MAX_QUOTE_CHARS = 1200;

  const state = { text: "" };

  // Exakt dieses Format setzt compose() zusammen. Der Server schneidet das
  // Zitat daran wieder ab, bevor er pruefen laesst, ob ein Agent-Memory-Beleg
  // die eigenen Worte des Nutzers sind (agent_memory.user_words): ein Absatz
  // aus einer Antwort ist Modell- oder Webtext, nie die Aussage des Nutzers.
  // Gemeinsamer, getesteter Vertrag: tests/fixtures/composer_quote_format.json.
  const FORMAT = Object.freeze({
    typedMarker: "\n\nQuoted from the previous answer:\n\u201c",
    quoteOnlyPrefix: "Please comment on this passage from the previous answer:\n\u201c",
    close: "\u201d"
  });

  function els() {
    return {
      box: document.getElementById("composerQuote"),
      text: document.getElementById("composerQuoteText"),
      remove: document.getElementById("composerQuoteRemove"),
      input: document.getElementById("questionInput")
    };
  }

  function normalize(raw) {
    const text = String(raw || "")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (text.length <= MAX_QUOTE_CHARS) return text;
    return `${text.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`;
  }

  function render() {
    const { box, text } = els();
    if (!box || !text) return;
    text.textContent = state.text;
    box.hidden = !state.text;
    if (window.App.agentChat?.isSelected?.()) window.updateQuestionInputAccess?.();
  }

  function set(raw) {
    state.text = normalize(raw);
    render();
    return state.text;
  }

  function clear() {
    if (!state.text) return;
    state.text = "";
    render();
  }

  // Der Composer waechst gerade um eine Zeile: erst danach steht fest, wohin
  // gescrollt werden muss, damit Zitat UND Feld im Bild sind.
  function focusComposer() {
    if (window.App.nativeChat?.focus()) return;
    const { input, box } = els();
    window.App.composer?.expand?.();
    if (input) {
      input.focus({ preventScroll: true });
      const end = input.value.length;
      try { input.setSelectionRange(end, end); } catch (_) { /* type=textarea only */ }
      window.App.resizeQuestionInput?.();
    }
    requestAnimationFrame(() => {
      (box && !box.hidden ? box : input)?.scrollIntoView({ block: "nearest" });
    });
  }

  // Die getippte Frage steht VORN, das Zitat darunter. Der Thread-Kopf, der
  // Seitentitel und der Bookmark-Name sind reiner Text und zeigen den Anfang
  // dieser einen Zeichenkette — sie muessen mit der Frage anfangen, nicht mit
  // einem fremden Absatz. Aus demselben Grund Anfuehrungszeichen statt
  // Markdown-"> ": ein Blockzitat-Zeichen, das nirgends gerendert wird, ist
  // ueberall dort sichtbarer Muell.
  function compose(question) {
    const typed = String(question ?? "").trim();
    if (!state.text) return String(question ?? "");
    return typed
      ? `${typed}${FORMAT.typedMarker}${state.text}${FORMAT.close}`
      : `${FORMAT.quoteOnlyPrefix}${state.text}${FORMAT.close}`;
  }

  // Die Umkehrung von compose() fuer die Anzeige einer gesendeten Nachricht:
  // getippte Frage und Zitat getrennt. Wie agent_memory.user_words schneidet
  // es am ERSTEN Marker. Ohne Zitat: { typed: text, quote: "" }.
  function split(message) {
    const text = String(message ?? "");
    const unquote = (rest) => rest.endsWith(FORMAT.close) ? rest.slice(0, -FORMAT.close.length) : rest;
    if (text.startsWith(FORMAT.quoteOnlyPrefix)) {
      return { typed: "", quote: unquote(text.slice(FORMAT.quoteOnlyPrefix.length)).trim() };
    }
    const index = text.indexOf(FORMAT.typedMarker);
    if (index < 0) return { typed: text, quote: "" };
    return { typed: text.slice(0, index), quote: unquote(text.slice(index + FORMAT.typedMarker.length)).trim() };
  }

  function bind() {
    const { remove, input } = els();
    remove?.addEventListener("click", () => {
      clear();
      input?.focus({ preventScroll: true });
    });
    render();
  }

  window.App.quote = {
    set,
    clear,
    text: () => state.text,
    has: () => !!state.text,
    compose,
    split,
    format: FORMAT,
    focusComposer,
    // Fuer composer-collapse.js: ein stehendes Zitat ist Angefangenes und darf
    // nicht hinter dem Ruecken des Nutzers weggeklappt werden.
    element: () => els().box
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
