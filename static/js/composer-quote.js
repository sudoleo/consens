// Context stays outside the editable question. Both send paths use the
// same single string, so thread history, retries and bookmarks agree on
// which words are the author's and which came from the previous answer.

(function () {
  "use strict";

  window.App = window.App || {};

  // Ein Zitat ist ein Beleg, kein Anhang: laenger als ein paar Absaetze waere
  // es die Frage selbst und wuerde das Wortlimit des Laufs auffressen.
  const MAX_QUOTE_CHARS = 1200;

  const state = { items: [], get text() { return this.items[0]?.text || ""; } };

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

  function normalize(raw, max = MAX_QUOTE_CHARS) {
    const text = String(raw || "")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (text.length <= max) return text;
    const end = /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max;
    return text.slice(0, end).trimEnd() + "…";
  }

  function render() {
    const { box, text } = els();
    if (!box || !text) return;
    // The page can hold several passages from the first one on.
    if (state.text && !window.App.native) window.App.later?.load?.("native-passages", { quiet: true });
    text.textContent = state.items.at(-1)?.text || "";
    box.hidden = !state.text;
    window.App.chatList?.draftsChanged?.();
    window.App.passages?.render(state.items);
    window.App.attachments?.syncPassages?.();
    if (window.App.agentChat?.isSelected?.()) window.updateQuestionInputAccess?.();
  }

  // Comments on changed lines (line-notes.js) belong to the same draft. With
  // some the snapshot is {quote, lines}, else what it is without them.
  const lineNotes = () => window.App.lineNotes;
  const waiting = () => lineNotes()?.list() || [];

  function set(raw) {
    const own = raw && !Array.isArray(raw) && typeof raw === "object" ? raw : { quote: raw };
    lineNotes()?.set(own.lines);
    return setPassages(own.quote ?? "");
  }

  // Two drafts of one chat: what both hold, a passage they share once.
  function both(first, second) {
    const parts = [first, second].map(raw => raw && !Array.isArray(raw) && typeof raw === "object" ? raw : { quote: raw });
    const lines = parts.flatMap(part => part.lines || []);
    const [own, more] = parts.map(({ quote }) => Array.isArray(quote) ? quote : quote ? [{ text: quote, comment: "" }] : []);
    const added = more.filter(item => !own.some(({ text, comment, link }) => link === item.link && text === item.text && (comment || "") === (item.comment || "")));
    const quote = own.length && added.length ? [...own, ...added] : parts[0].quote || parts[1].quote || "";
    return lines.length ? { quote, lines } : quote;
  }

  // Messages that were written one after the other, as one draft: the words of
  // all, and their comments apart from them again. `spoken`: what of all of
  // them was dictated.
  function unpack(messages, spoken, batches = []) {
    let quote = "";
    const text = messages.map((message, index) => {
      const back = draft(message, spoken, batches[index]);
      if (!back.quote?.lines && ((window.App.native && !back.quote?.some?.(item => item.link)) || !back.quote)) return message;
      quote = quote ? both(quote, back.quote) : back.quote;
      return back.text;
    }).filter(words => words?.trim()).join("\n\n");
    return { text, quote };
  }

  // One message as the draft it was: what set() takes, and the typed words.
  function draft(message, spoken = [], files) {
    const { typed, quote, items = quote, lines } = split(message);
    const restored = typeof items === "string" && items.length > MAX_QUOTE_CHARS
      ? [{ text: items, comment: "", whole: true }] : items;
    for (const item of Array.isArray(items) ? items : []) {
      if (item.images && files) {
        const pictures = files.filter(isPicture);
        for (const n of item.images) {
          const picture = pictures[n - 1];
          if (picture) {
            item.link ||= picture.passage;
            picture.passage = link(item);
          }
        }
      }
      if (item.text.length > MAX_QUOTE_CHARS) item.whole = true;
      const heard = spoken.filter(piece => item.comment.includes(piece));
      if (heard.length) item.spoken = heard;
    }
    return { text: typed, quote: lines ? { quote: restored, lines } : restored };
  }

  // Several messages as one (connect-outbox.js). One after the other, only the
  // passages and comments of the last could be told from the words around them.
  function join(messages, batches = [], carried = null) {
    // When a conversation changes sides some pictures stay behind. The numbers
    // in the quote belong to the pictures that actually go, in their final order.
    const kept = carried?.filter(isPicture).map(file => file.id);
    let offset = 0;
    return composeDrafts(messages.map((message, index) => {
      const part = draft(message);
      const items = part.quote?.lines ? part.quote.quote : part.quote;
      const pictures = batches[index]?.filter(isPicture) || [];
      if ((kept || offset) && Array.isArray(items)) {
        for (const item of items) if (item.images) {
          item.images = kept ? item.images.map(n => kept.indexOf(pictures[n - 1]?.id) + 1).filter(Boolean)
            : item.images.map(n => n + offset);
        }
      }
      offset += pictures.length;
      return part;
    }));
  }

  function composeDrafts(drafts) {
    const parts = drafts.map(({ text, quote }) => {
      const passages = quote?.lines ? quote.quote : quote;
      return { text: text.trim() ? text : "", lines: quote?.lines || [], items: Array.isArray(passages) ? passages : passages ? [{ text: passages, comment: "" }] : [] };
    });
    const lines = parts.flatMap(part => part.lines), items = parts.flatMap(part => part.items);
    const own = [...parts.map(part => part.text), lines.length ? lineNotes().compose(lines) : ""].filter(Boolean).join("\n\n");
    return items.length ? framed(own, items) : own;
  }

  function setPassages(raw) {
    // On a failed send restore the words and notes without DOM ranges
    // from a previous rendering of the answer.
    const items = Array.isArray(raw) ? raw : [{ text: raw }];
    state.items = items.map(({ text, comment, asked, spoken, whole, link }) => ({
      ...(link ? { link } : {}), text: normalize(text, whole ? Infinity : MAX_QUOTE_CHARS), ...(whole ? { whole: true } : {}), comment: String(comment || ""), ...(asked ? { asked: true } : {}), ...(spoken ? { spoken } : {})
    })).filter(item => item.text);
    render();
    return state.text;
  }

  // After "Ask about this" the field belongs to that passage (`asked`): what
  // is typed there is the comment on it, not a question about all of them.
  const joined = (...parts) => parts.map(part => part.trim()).filter(Boolean).join("\n");
  const asked = () => state.items.find(item => item.asked);

  // Draft links survive renumbering and duplicate filenames. Only ordinals in
  // the outgoing image list belong in the message, never a local identifier.
  const link = (item = asked()) => item ? (item.link ||= crypto.randomUUID()) : undefined;
  const numberOf = key => key ? state.items.findIndex(item => item.link === key) + 1 : 0;
  const isPicture = file => file.mime?.startsWith("image/") && !file.previewOnly;

  function claim() {
    const item = state.items.at(-1);
    // Words that already stand there were not written for this passage.
    if (!item || item.asked || !window.App.passages?.enabled() || els().input?.value.trim()) return;
    item.asked = true;
    render();
  }

  // What was typed goes to its passage, and the field is free for the next.
  function settle() {
    const item = asked(), { input } = els();
    if (!item || !input?.value.trim()) return;
    delete item.asked;
    const spoken = [...(item.spoken || []), ...window.App.dictated.pieces(input)];
    if (spoken.length) item.spoken = spoken;
    item.comment = joined(item.comment, input.value);
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    render();
  }

  // "Passage 2" for the field's hint, 0 while it belongs to none.
  const askedNumber = () => state.items.findIndex(item => item.asked) + 1;

  function add(raw, range) {
    if (!window.App.passages?.enabled()) return setPassages(raw);
    const text = normalize(raw);
    if (!text) return;
    settle();
    delete asked()?.asked;
    // Two paragraphs (or two separate words) may have identical content.
    // Reopen only when the selection refers to the same place. A restored
    // draft can have lost its range and may claim it again.
    const old = state.items.find(item => {
      if (item.text !== text) return false;
      const other = item.range;
      if (!range || !other?.startContainer.isConnected || other.collapsed) return true;
      return range.compareBoundaryPoints(Range.END_TO_START, other) < 0
        && range.compareBoundaryPoints(Range.START_TO_END, other) > 0;
    });
    if (old) {
      if (range) old.range = range;
      window.App.passages.edit(old);
      return;
    }
    state.items.push({ text, comment: "", range });
    render();
  }

  // An answer from the side chat (side-chat.js), taken over as a whole: this
  // chat never saw it, so it needs more of it than a passage it wrote itself.
  function whole(raw, max) {
    const text = normalize(raw, max);
    if (!text) return;
    const item = { text, comment: "", ...(text.length > MAX_QUOTE_CHARS ? { whole: true } : {}) };
    state.items = window.App.passages?.enabled() ? [...state.items, item] : [item];
    render();
  }

  function apply(items) {
    // Removing a passage also withdraws the images explicitly added to it.
    const removed = state.items.filter(old => old.link && !items.some(item => item.link === old.link));
    if (removed.length) {
      window.pendingAttachments = window.pendingAttachments.filter(file => !removed.some(old => old.link === file.passage));
      window.renderAttachmentChips();
    }
    items.forEach(item => { if (item.comment) delete item.asked; });
    state.items = items;
    render();
  }

  function snapshot() {
    const lines = waiting();
    return lines.length ? { quote: passages(), lines } : passages();
  }
  function passages() {
    // Side answers and reviews have already been limited by their sender.
    // Keep that distinction when the passage editor or a draft restores them.
    if (!state.items[0]?.link && state.items.length < 2 && !state.items[0]?.comment && !state.items[0]?.whole && !asked()) return state.text;
    return state.items.map(({ text, comment, asked, spoken, whole, link }) => ({ text, comment, ...(link ? { link } : {}), ...(whole ? { whole: true } : {}), ...(asked ? { asked } : {}), ...(spoken ? { spoken } : {}) }));
  }
  // What of the comments was dictated in the field (settle) and still stands there.
  const spoken = () => state.items.flatMap(item => item.spoken || []);
  // Every word the user wrote in a message, where it only says that it was dictated.
  const authored = message => {
    const { typed, items = [] } = split(message);
    return [typed, ...items.map(item => item.comment)].filter(words => words.trim());
  };

  function clear() {
    lineNotes()?.clear();
    if (!state.text) return;
    state.items = [];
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
  // Author comments stay above the first quote marker and the answer
  // passages below it. The server already cuts there for memory and
  // user-provided links. Continuation lines belong to the same item.
  function numbered(number, text) {
    return "[" + number + "] " + text.trim().replace(/\r?\n/g, "\n› ");
  }

  // The words with the comments under them, without the passages: what goes
  // into an answer that is being written (agent-chat.js steer).
  function withLines(question) {
    const lines = waiting();
    const typed = String(question ?? "");
    return lines.length ? [typed, lineNotes().compose(lines)].filter(text => text.trim()).join("\n\n") : typed;
  }

  function compose(question, files) {
    // A single passage needs no number: the question stands above it.
    const mine = state.items.length > 1 || state.items[0]?.comment.trim() ? asked() : null;
    const words = mine ? String(question ?? "").trim() : "";
    const own = withLines(words ? "" : question);
    if (!state.text) return own;
    const pictures = (files || window.pendingAttachments || []).filter(file => isPicture(file) && file.data);
    return framed(own.trim() ? own : "", state.items.map(item => {
      const images = item.link ? pictures.flatMap((file, i) => file.passage === item.link ? [i + 1] : []) : [];
      return { ...item, images, comment: words && item === mine ? joined(item.comment, words) : item.comment };
    }));
  }
  // A whole message to the AI with the words of another one under it, sent
  // without the field: what is being written there stays.
  const frame = (typed, text, max) => framed(typed.trim(), [{ text: normalize(text, max), comment: "" }]);
  function framed(typed, items) {
    if (items.length > 1 || items[0].comment.trim() || items[0].images?.length) {
      const notes = items.map((item, i) => item.comment.trim() ? "↳ " + numbered(i + 1, item.comment) : "")
        .filter(Boolean).join("\n");
      const words = [typed, notes].filter(Boolean).join("\n\n");
      const quotes = items.map((item, i) => numbered(i + 1, item.text)
        + (item.images?.length ? "\n📎 " + item.images.map(n => "Image " + n).join(", ") : "")).join("\n");
      return (words ? words + FORMAT.typedMarker : FORMAT.quoteOnlyPrefix) + quotes + FORMAT.close;
    }
    return typed
      ? `${typed}${FORMAT.typedMarker}${items[0].text}${FORMAT.close}`
      : `${FORMAT.quoteOnlyPrefix}${items[0].text}${FORMAT.close}`;
  }

  // Die Umkehrung von compose() fuer die Anzeige einer gesendeten Nachricht:
  // getippte Frage und Zitat getrennt. Wie agent_memory.user_words schneidet
  // es am ERSTEN Marker. Ohne Zitat: { typed: text, quote: "" }.
  function paired(typed, quote) {
    if (!quote.startsWith("[1] ")) return { typed, quote };
    const items = [];
    for (const line of quote.split("\n")) {
      const prefix = "[" + (items.length + 1) + "] ";
      if (line.startsWith(prefix)) items.push({ text: line.slice(prefix.length), comment: "" });
      else if (items.length && line.startsWith("›")) items.at(-1).text += "\n" + line.slice(2);
      else if (items.length && !items.at(-1).images && /^📎 Image [1-9]\d*(?:, Image [1-9]\d*)*$/.test(line)) {
        items.at(-1).images = line.match(/\d+/g).map(Number);
      } else return { typed, quote };
    }
    const boundary = typed.lastIndexOf("\n\n");
    const tail = boundary < 0 ? typed : typed.slice(boundary + 2);
    // A normal question can itself end in a numbered list ("[1] …").
    if (/^↳ \[\d+\] /.test(tail)) {
      let item;
      for (const line of tail.split("\n")) {
        if (item && line.startsWith("›")) { item.comment += "\n" + line.slice(2); continue; }
        const label = /^↳ \[(\d+)\] (.*)/.exec(line);
        item = label && items[Number(label[1]) - 1];
        if (!item || item.comment) return { typed, quote };
        item.comment = label[2];
      }
      typed = boundary < 0 ? "" : typed.slice(0, boundary);
    } else if (items.length === 1 && !items[0].images) return { typed, quote };
    return { typed, quote, items };
  }

  // `lines`: the comments on changed lines, where there are some.
  function split(message) {
    const parts = unquoted(message), found = lineNotes()?.read(parts.typed);
    return found ? { ...parts, typed: found.typed, lines: found.notes } : parts;
  }

  function unquoted(message) {
    const text = String(message ?? "");
    const unquote = (rest) => rest.endsWith(FORMAT.close) ? rest.slice(0, -FORMAT.close.length) : rest;
    if (text.startsWith(FORMAT.quoteOnlyPrefix)) {
      return paired("", unquote(text.slice(FORMAT.quoteOnlyPrefix.length)).trim());
    }
    const index = text.indexOf(FORMAT.typedMarker);
    if (index < 0) return { typed: text, quote: "" };
    return paired(text.slice(0, index), unquote(text.slice(index + FORMAT.typedMarker.length)).trim());
  }

  function bind() {
    const { remove, input } = els();
    remove?.addEventListener("click", () => {
      apply([]);
      if (window.App.nativeChat?.focus()) return;
      input?.focus({ preventScroll: true });
    });
    render();
  }

  window.App.quote = {
    set,
    add,
    claim,
    settle,
    askedNumber,
    link,
    numberOf,
    whole,
    apply,
    snapshot,
    clear,
    text: () => state.text || lineNotes()?.compose(waiting()) || "",
    has: () => !!state.text || waiting().length > 0,
    both,
    unpack,
    draft,
    join,
    reword: (message, text) => composeDrafts([{ ...draft(message), text }]),
    withLines,
    spoken,
    authored,
    compose,
    frame,
    split,
    format: FORMAT,
    focusComposer,
    // Fuer composer-collapse.js: ein stehendes Zitat ist Angefangenes und darf
    // nicht hinter dem Ruecken des Nutzers weggeklappt werden.
    element: () => els().box
  };

  // A swipe on iPhone can start a quote without a selection first.
  if (window.App.native?.can?.("chat-controls")) {
    const prepare = () => window.App.later?.load?.("native-passages", { quiet: true });
    prepare();
    window.addEventListener("online", prepare);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
