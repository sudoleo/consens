// Pure text/DOM anchor location used by Consensus markers.
(function () {
  window.App = window.App || {};

  function create(stripMarkdown) {
    function normalizeForSearch(value) {
      return normalizeWithOffsets(String(value || "")).norm.trim();
    }
    
    // Sucht den normalisierten Needle in einem Rohtext und liefert die
    // Original-Offsets (für splitText/Range) zurück.
    function normalizeWithOffsets(raw) {
      let norm = "";
      const map = [];
      const ends = [];
      let offset = 0;
      for (const original of raw) {
        const start = offset;
        offset += original.length;
        let ch = original.toLowerCase();
        if (/[“”„‘’«»"]/.test(ch)) ch = '"';
        if (/\s/.test(ch)) {
          if (norm.endsWith(" ") || norm === "") continue;
          ch = " ";
        }
        norm += ch;
        // Normalize needle and haystack identically, including contextual
        // casing and astral code points; DOM ranges use original UTF-16 units.
        for (let j = 0; j < ch.length; j++) {
          map.push(start);
          ends.push(offset);
        }
      }
      return { norm, map, ends };
    }

    function findRangesInText(raw, normNeedle) {
      const { norm, map, ends } = normalizeWithOffsets(raw);
      if (!normNeedle) return [];
      const ranges = [];
      let from = 0;
      let idx;
      while ((idx = norm.indexOf(normNeedle, from)) !== -1) {
        ranges.push({ start: map[idx], end: ends[idx + normNeedle.length - 1] });
        from = idx + Math.max(1, normNeedle.length);
      }
      return ranges;
    }
    
    function findRangeInText(raw, normNeedle) {
      return findRangesInText(raw, normNeedle)[0] || null;
    }
    
    function findRangeInTextNode(node, normNeedle) {
      return findRangeInText(node.nodeValue || "", normNeedle);
    }
    
    // Quellentags im Ankertext. Im Konsens-MARKDOWN steht "…330 m.[S1]",
    // im gerenderten DOM ist daraus eine .src-ref-Pille (Favicon + Domain)
    // geworden — und der wird beim Markieren uebersprungen. Ein Anker mit
    // Tag fand deshalb nie seine Stelle, obwohl der Consensus-Prompt die
    // Tags ausgerechnet an die ZENTRALEN Faktenaussagen haengt. Eine
    // zusaetzliche tagfreie Variante deckt genau diese Faelle ab.
    // Dieselbe Tag-Form, die linkifySourceTags erkennt ([S1], [1], [S1, S2]).
    const SOURCE_TAG_RE = /\[S?\d+(?:\s*,\s*S?\d+)*\]/gi;
    
    function withoutSourceTags(value) {
      const text = String(value || "");
      if (!SOURCE_TAG_RE.test(text)) {
        SOURCE_TAG_RE.lastIndex = 0;
        return "";
      }
      SOURCE_TAG_RE.lastIndex = 0;
      // Bei alten Bookmarks ("Aussage [S1].") zieht der Renderer das
      // Satzzeichen VOR den Chip. Der Leerraum, der dabei verschwindet,
      // faellt hier ebenfalls weg, sonst passt der Anker erneut nicht.
      return text.replace(SOURCE_TAG_RE, " ").replace(/\s+([.,;:!?])/g, "$1");
    }
    
    // A list of steps drops the stop that closed an item's bold title
    // (answer-shapes.js dropTitleStop): "**Ask.** Three", "**Ask**: three" and
    // "**Ask** \u2013 three" all stand as "Ask three" on the page.
    function withoutTitleStop(value) {
      return value
        .replace(/^(\s*(?:\d+[.)]\s+)?\*\*[^*]*[^*.])[.:](\s*\*\*)/, "$1$2")
        .replace(/^(\s*(?:\d+[.)]\s+)?\*\*[^*]+\*\*)(?:[.:](?!\.)|\s*(?:[\u2013\u2014]\s*|-\s+))/, "$1 ");
    }

    // Erst die vollen Varianten (ohne und mit Auszeichnung), dann die
    // gekuerzten. Eine auf acht Woerter gestutzte Variante darf nie vor
    // einem vollstaendigen Treffer gewinnen.
    function searchVariants(text) {
      const full = [];
      const short = [];
      const seen = new Set();
      const stripped = stripMarkdown(text);
      // Die tagfreien Varianten stehen bewusst HINTER den originalen:
      // ein exakter Treffer darf nie gegen eine bereinigte Fassung
      // verlieren.
      const candidates = [stripped, text];
      [stripped, text].forEach(function (candidate) {
        const cleaned = withoutSourceTags(candidate);
        if (cleaned) candidates.push(cleaned);
      });
      // Eine gerenderte Formel ist ein .katex-Block: ihr Text wird beim
      // Markieren uebersprungen und steht in der flachen Sicht gar nicht.
      // Der Anker traegt aber den LaTeX-Quelltext. Die formelfreie Fassung
      // ist die einzige, die auf beides passt - und steht deshalb ganz
      // hinten, hinter jeder woertlichen Variante.
      candidates.slice().forEach(function (candidate) {
        const withoutMath = window.ConsensusMath?.stripMath?.(candidate);
        if (withoutMath) candidates.push(withoutMath);
      });
      // Bold over two sentences leaves each of them one half of its signs;
      // the page shows none. Behind every literal form: a "*" may be text.
      const source = String(text || "");
      const titled = withoutTitleStop(source);
      if (titled !== source) candidates.push(stripMarkdown(titled));
      if (/\*\*|__|~~/.test(stripped)) candidates.push(stripped.replace(/\*{2,3}|_{2,3}|~~/g, ""));
      candidates.forEach(function (candidate) {
        const norm = normalizeForSearch(candidate)
          .replace(/^(\.{3}|…)\s*/, "").replace(/\s*(\.{3}|…)$/, "");
        if (!norm || seen.has(norm)) return;
        seen.add(norm);
        full.push(norm);
        const words = norm.split(" ");
        if (words.length > 8) {
          const head = words.slice(0, 8).join(" ");
          if (seen.has(head)) return;
          seen.add(head);
          short.push(head);
        }
      });
      return full.concat(short);
    }
    
    // Textknoten, die beim Markieren und bei der Ankersuche uebersprungen
    // werden: die Quoten-Badges und die [S1]-Quellenchips sind UI (ihr Text
    // wuerde die Offsets verschieben), Code und KaTeX duerfen nicht
    // angefasst werden.
    // `.src-ref` sind die Quellen-Pillen im Konsens. Ohne sie hier wurde ihr Text als Satzteil gewrappt und trug
    // dann die Unterstreichung der Passage — eine bernsteinfarbene Domain
    // sieht aus wie ein Fehler, nicht wie eine Quellenangabe.
    // A picture the agent placed in its answer (.md-picture) is the app's,
    // not a sentence: its caption and source are never marked.
    const MARK_SKIP_SELECTOR =
      ".claim-badge, .source-link, .src-ref, .src-ref-sep, .md-picture, code, pre, .katex";
    const UI_SKIP_SELECTOR = ".claim-badge, .source-link, .src-ref, .src-ref-sep, .md-picture";
    // Inline-Code wird nie umwickelt, ist aber Satztext: der Anker traegt ihn
    // ("`npm` installs ..."), und der Server zaehlt gleiche Saetze mit ihm.
    // Ohne ihn in der flachen Sicht fand ein solcher Satz nie seine Stelle.
    const SEARCH_ONLY_SELECTOR = "code";
    // Im Markdown beginnt hier ein Satz mit `, [, * oder $, nicht mit einem
    // Kleinbuchstaben: der Server trennt davor (_sentence_spans), auch wenn
    // der sichtbare Text klein weitergeht. Quellenchips sind keine solche
    // Grenze, ein [S1] steht dort schon vor dem Leerraum.
    const MARKUP_SELECTOR = "a, strong, b, em, i, del, s, code, .katex";
    const BLOCK_SELECTOR = "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, dd, dt";
    
    // --- Inline-Marker: Satzgrenzen und Text-Wrapping -----------------
    // Ein Anker ohne Satznummer ist absichtlich kurz (5-12 Wörter). Als
    // Markierungseinheit wäre er zu klein: ein unterstrichenes Fragment
    // mitten im Satz wirkt zufällig. Für die Darstellung wird deshalb auf
    // den umgebenden Satz ausgedehnt, der Anker selbst bleibt intern
    // unverändert (Popover zitiert weiter den Anker).
    
    // Über diese Länge hinaus ist "der ganze Satz" keine Hilfe mehr,
    // sondern eine Wand aus Unterstreichung: dann nur der Anker.
    const MAX_MARK_CHARS = 400;
    
    // Abkürzungen, deren Punkt kein Satzende ist.
    const ABBREVIATIONS = [
      "z.b", "u.a", "d.h", "u.u", "i.d.r", "ggf", "bzw", "ca", "etc", "usw",
      "vgl", "evtl", "inkl", "exkl", "nr", "abb", "tab", "bspw", "dr", "prof",
      "mr", "mrs", "ms", "st", "vs", "approx", "e.g", "i.e", "cf", "fig",
      "no", "inc", "ltd", "co", "al", "jr", "sr", "ph.d"
    ];
    const QUANTITY_ABBREVIATIONS = ["tsd", "mio", "mill", "mrd", "bn", "bln"];
    const CURRENCY_AFTER_QUANTITY = /^(?:[$€£¥₹₽₩₺₫₴₦₱₪]|(?:USD|EUR|GBP|CHF|JPY|CNY|RMB|CAD|AUD|NZD|SEK|NOK|DKK|PLN|CZK|HUF|INR)\b)/i;
    
    function wordBeforeDot(text, dotIndex) {
      const before = text.slice(Math.max(0, dotIndex - 12), dotIndex).toLowerCase();
      return (before.match(/[a-zäöüß.]+$/) || [""])[0];
    }

    // Deutsche Ordinalzahl mit Punkt ("am 10. Oktober", "der 3. Platz"):
    // kein Satzende. Spiegel von _ORDINAL_FOLLOWERS in consensus_engine.py.
    const ORDINAL_FOLLOWERS = new Set([
      "januar", "jänner", "februar", "märz", "marts", "april", "mai", "maj", "juni",
      "juli", "august", "september", "oktober", "november", "dezember", "december",
      "jan", "feb", "mär", "mrz", "apr", "jun", "jul", "aug", "sep", "sept", "okt", "nov", "dez",
      "jahrhundert", "jahrhunderts", "jahrtausend", "platz", "rang", "stelle", "mal",
      "klasse", "liga", "runde", "etappe", "spieltag", "tag", "woche", "quartal",
      "auflage", "stock", "stockwerk", "etage", "geburtstag", "jahrestag", "lauf"
    ]);
    function isOrdinalBefore(text, dotIndex) {
      const number = text.slice(Math.max(0, dotIndex - 4), dotIndex).match(/(?:^|[^\p{L}\p{N}])(\p{N}{1,3})$/u);
      if (!number) return false;
      const word = text.slice(dotIndex + 1).match(/^\s+(\p{L}+)/u);
      return Boolean(word) && ORDINAL_FOLLOWERS.has(word[1].toLowerCase());
    }

    function isAbbreviationBefore(text, dotIndex) {
      if (isOrdinalBefore(text, dotIndex)) return true;
      const word = wordBeforeDot(text, dotIndex);
      if (ABBREVIATIONS.includes(word)) return true;
      if (!QUANTITY_ABBREVIATIONS.includes(word)) return false;
      return CURRENCY_AFTER_QUANTITY.test(text.slice(dotIndex + 1).trimStart());
    }
    
    // Ist text[i] ("." / "!" / "?") ein echtes Satzende? `breaks` sind die
    // Stellen der flachen Sicht, an denen eine Auszeichnung beginnt
    // (collectTextSlices).
    function isSentenceEnd(text, i, breaks) {
      const ch = text[i];
      if (ch === ".") {
        const prev = text[i - 1] || "";
        const next = text[i + 1] || "";
        if (/\d/.test(prev) && /\d/.test(next)) return false;          // 1.5
        // Bei "..." sind die ersten beiden Punkte kein Ende; der letzte
        // wird wie das einzelne Unicode-Ellipsis behandelt.
        if (next === ".") return false;
        // Einzelner Großbuchstabe davor = Initial ("J. R. R.")
        if (/[A-ZÄÖÜ]/.test(prev) && !/[A-Za-zÄÖÜäöüß]/.test(text[i - 2] || " ")) return false;
        if (isAbbreviationBefore(text, i)) return false;
      }
      // Schließende Anführungszeichen/Klammern gehören noch zum Satz.
      let j = i + 1;
      while (j < text.length && /["'”’»)\]]/.test(text[j])) j++;
      if (j >= text.length) return true;
      if (!/\s/.test(text[j])) return false;
      let k = j;
      while (k < text.length && /\s/.test(text[k])) k++;
      if (k >= text.length) return true;
      // Beginnt dahinter Code, ein Link oder Fettes, ist das ein Satzanfang,
      // wie klein der sichtbare Text auch weitergeht.
      if (breaks) {
        for (let p = j; p <= k; p++) if (breaks.has(p)) return true;
      }
      // Kleinbuchstabe danach spricht gegen einen Satzanfang.
      return !/[a-zäöüß]/.test(text[k]);
    }

    // Endet [.., end) bereits auf einem Satzende? Loest der Anker eine
    // Satznummer auf (statt eines 5-12-Wort-Ausschnitts), ist das der
    // Normalfall — und dann darf nicht weitergedehnt werden, sonst
    // verschluckt der erste Satz den zweiten und beide Claims landen auf
    // derselben Markierung.
    function endsAtSentenceBoundary(text, end, breaks) {
      let i = end - 1;
      while (i >= 0 && /["'”’»)\]]/.test(text[i])) i--;
      return i >= 0 && /[.!?…]/.test(text[i]) && isSentenceEnd(text, i, breaks);
    }

    // Dehnt [start,end) auf die umgebenden Satzgrenzen aus.
    function sentenceBounds(text, start, end, breaks) {
      let s = start;
      while (s > 0) {
        const i = s - 1;
        if (text[i] === "\n") break;
        if (/[.!?…]/.test(text[i]) && isSentenceEnd(text, i, breaks)) break;
        s--;
      }
      while (s < end && /\s/.test(text[s])) s++;

      let e = end;
      while (!endsAtSentenceBoundary(text, e, breaks) && e < text.length) {
        const ch = text[e];
        if (ch === "\n") break;
        if (/[.!?…]/.test(ch) && isSentenceEnd(text, e, breaks)) {
          e++;
          while (e < text.length && /["'”’»)\]]/.test(text[e])) e++;
          break;
        }
        e++;
      }
      while (e > s && /\s/.test(text[e - 1])) e--;
    
      if (e - s > MAX_MARK_CHARS) return { start: start, end: end };
      return { start: s, end: e };
    }
    
    // Blockelement, in dem ein Textknoten steht (Grenze der Ausdehnung).
    function blockOf(node, container) {
      const el = node.parentElement;
      if (!el) return container;
      const block = el.closest(BLOCK_SELECTOR);
      return (block && container.contains(block)) ? block : container;
    }
    
    // Flache Textsicht eines Blocks: alle markierbaren Textknoten in
    // Dokumentreihenfolge mit ihren Offsets im zusammengesetzten Text.
    // Inline-Code steht mit im Text, aber ohne Slice: gesucht wird darin,
    // umwickelt nie. `breaks` haelt fest, wo eine Auszeichnung beginnt.
    // Nur der eigene Text: der eines Blocks darin (ein <p> im <li>, die
    // Unterliste) ist dessen Sicht, sonst zaehlte jeder Satz darin doppelt.
    function collectTextSlices(block, container) {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      const slices = [];
      const breaks = new Set();
      let flat = "";
      let markup = null;
      let node;
      while ((node = walker.nextNode())) {
        if (node.nodeType === 1) {
          // The server ends a sentence at a hard line break too.
          if (node.tagName === "BR" && blockOf(node, container) === block) flat += "\n";
          continue;
        }
        const raw = node.nodeValue || "";
        if (!raw || blockOf(node, container) !== block) continue;
        const parent = node.parentElement;
        if (parent?.closest(UI_SKIP_SELECTOR)) continue;
        const element = parent?.closest(MARKUP_SELECTOR);
        const current = element && block.contains(element) ? element : null;
        if (current && current !== markup) breaks.add(flat.length);
        markup = current;
        if (parent?.closest(MARK_SKIP_SELECTOR)) {
          if (parent.closest(SEARCH_ONLY_SELECTOR) && !parent.closest("pre, .katex")) flat += raw;
          continue;
        }
        slices.push({ node, start: flat.length, end: flat.length + raw.length });
        flat += raw;
      }
      return { slices, flat, breaks };
    }

    // Deckt der Treffer genau einen ganzen Satz ab? Nur solche zaehlt der
    // Server fuer anchor_occurrence (_sentence_reference).
    function isWholeSentence(hit) {
      const bounds = sentenceBounds(hit.flat, hit.start, hit.end, hit.breaks);
      return bounds.start === hit.start && bounds.end === hit.end;
    }
    
    // Anker -> konkreter Bereich in der flachen Textsicht seines Blocks.
    // Mit Vorkommensnummer (Satzanker des Servers) zaehlen zuerst nur
    // Treffer, die einen ganzen Satz abdecken: "The tower is 330 m tall."
    // steckt auch in "In short, the tower is 330 m tall.", ist dort aber
    // nicht der gemeinte Satz. Passt so keiner, gilt die alte Zaehlung.
    function locateAnchor(container, anchor, occurrence) {
      const sentenceReference = Number.isInteger(occurrence) && occurrence >= 0;
      const wanted = sentenceReference ? occurrence : 0;
      const blocks = [];
      const seenBlocks = new Set();
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        // marked setzt "\n" zwischen die Bloecke: das macht die Antwort selbst
        // (oder ein <li> um sein <p>) zu keinem Block mit eigenem Text.
        if (!/\S/.test(node.nodeValue || "") || node.parentElement?.closest(MARK_SKIP_SELECTOR)) continue;
        const block = blockOf(node, container);
        if (!seenBlocks.has(block)) {
          seenBlocks.add(block);
          blocks.push(block);
        }
      }
    
      for (const needle of searchVariants(anchor)) {
        const hits = [];
        blocks.forEach(function (block) {
          const view = collectTextSlices(block, container);
          if (!view.slices.length) return;
          findRangesInText(view.flat, needle).forEach(function (range) {
            hits.push({
              block: block,
              slices: view.slices,
              flat: view.flat,
              breaks: view.breaks,
              start: range.start,
              end: range.end
            });
          });
        });
        if (sentenceReference) {
          const whole = hits.filter(isWholeSentence);
          if (whole[wanted]) return whole[wanted];
        }
        if (hits[wanted]) return hits[wanted];
        if (occurrence == null && hits[0]) return hits[0];
      }
      return null;
    }
    
    // Wrappt [start,end) der flachen Sicht in <span class="...">.
    // Bewusst pro Textknoten statt per Range.extractContents: erhaltene
    // Inline-Auszeichnung (<strong>, [S1]-Links, KaTeX) bleibt exakt an
    // ihrem Platz, es wird nichts umgehängt.
    return Object.freeze({
      normalizeForSearch,
      findRangesInText,
      findRangeInText,
      findRangeInTextNode,
      searchVariants,
      sentenceBounds,
      locateAnchor
    });
  }

  window.App.consensusAnchor = Object.freeze({ create });
})();
