/**
 * Reads a review and finds its quotes in the answer, exactly as consens' own
 * reviewers do on the server (app/services/agent_audit.py parse_review,
 * place_marks; consensus_engine.py _enumerate_consensus_sentences), so that the
 * page draws the marks of both the same way. It is a second copy only because
 * nothing of a chat here is handed to consens to be worked on:
 * tests/fixtures/connect_marks.json is written by the server's code and holds
 * this file to it (tests/test_connect_marks.py says how to renew it).
 */
import { REMOVED, cleanUrl, withoutSecrets } from "./secrets.mjs";

const MAX_MARKS = 20;
const QUOTE_CHARS = 400;
const NOTE_CHARS = 600;
const SUMMARY_CHARS = 20_000;
const SOURCE_CHARS = 1000;
const TARGET_CHARS = 200;
const ANCHOR_CHARS = 280;
const MIN_QUOTE_CHARS = 4;
const MAX_MARK_SENTENCES = 3;
const MIN_SENTENCE_WORDS = 3;
const CELL_PART_CHARS = 12;

export const KINDS = ["wrong", "doubtful", "incomplete"];
export const severity = (kind) => KINDS.length - KINDS.indexOf(kind);
const KIND_WORDS = {
  wrong: ["wrong", "false", "incorrect", "inaccurate", "error"],
  doubtful: ["doubtful", "doubt", "questionable", "uncertain", "unsupported", "unverified", "outdated", "overstated", "misleading"],
  incomplete: ["incomplete", "missing", "omission", "omitted", "gap"],
};
const KIND_OF = new Map(Object.entries(KIND_WORDS).flatMap(([kind, words]) => words.map((word) => [word, kind])));

/** The server counts characters, JavaScript halves of them. */
export const shorten = (text, limit, end) => {
  if (text.length <= limit) return text;
  const chars = Array.from(text);
  return chars.length <= limit ? text : chars.slice(0, limit - end.length).join("").trimEnd() + end;
};

// --- Reading the reply --------------------------------------------------------

/** What follows a quote mark that ends a string; anything else makes it one left unescaped inside. */
const STRING_END = /\s*(?:[}\]:]|,\s*(?:["{[}\]\d-]|$)|$)/y;
const TRAILING_COMMA = /,\s*[}\]]/y;
const matchesAt = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.test(text);
};

/** Two slips models make in JSON undone: an unescaped quote mark in a string and a comma before a closing bracket. */
function mended(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  let last = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') {
        if (matchesAt(STRING_END, text, at + 1)) inString = false;
        else out += "\\";
      }
    } else if (char === '"') inString = true;
    else if (char === "," && !["", "[", "{", ",", ":"].includes(last) && matchesAt(TRAILING_COMMA, text, at)) continue;
    out += char;
    if (/\S/.test(char)) last = char;
  }
  return out;
}

/** JSON.parse takes no line break in a string and nothing behind the value; a reply may have both. */
function valueAt(text) {
  const keys = [];
  let stringStart = 0;
  let inString = false;
  let out = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      if (char === "\\") {
        out += char + (text[at + 1] ?? "");
        at += 1;
        continue;
      }
      if (char === '"') {
        inString = false;
        // JSON.parse silently keeps the last value, even for two different verdicts.
        if (matchesAt(/\s*:/y, text, at + 1)) {
          const object = keys.at(-1);
          let key;
          try { key = JSON.parse(text.slice(stringStart, at + 1)); } catch { return null; }
          if (!object || object.has(key)) return null;
          object.add(key);
        }
      }
      out += char < " " ? `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}` : char;
      continue;
    }
    if (char === '"') {
      inString = true;
      stringStart = at;
    } else if (char === "{" || char === "[") keys.push(char === "{" ? new Set() : null);
    else if (char === "}" || char === "]") keys.pop();
    out += char;
    if (!keys.length) {
      try {
        return { value: JSON.parse(out), end: at + 1 };
      } catch {
        return null;
      }
    }
  }
  return null;
}

// Keep the outer list even after introductory words. A Markdown source
// such as [2026 Report](https://…) can look like the start of another list.
// Only skip the link itself, never the rest of the reply after a source.
const LIST_START = String.raw`(?![^\[\]{}\r\n]+\]\(https?://[^\s{}\[\]]+\))\s*(?=\{|\]|\[|"|-?\d|null\b|true\b|false\b|$)`;
const OPENING = new RegExp(String.raw`\{|(?:^\[|\[(?![0-9]+\]))${LIST_START}`);
const SECOND_VALUE = new RegExp(String.raw`\{\s*(?="|\}|$)|\[(?![0-9]+\])${LIST_START}`);

export function readReply(text) {
  const raw = text.trim().replace(/^```[A-Za-z]*\s*|\s*```\s*$/g, "");
  const start = raw.search(OPENING);
  if (start < 0) return null;
  let candidate = raw.slice(start);
  let found = valueAt(candidate);
  if (!found) {
    candidate = mended(candidate);
    found = valueAt(candidate);
  }
  if (!found) return null;
  // Even an unfinished second verdict makes the first one ambiguous.
  const rest = candidate.slice(found.end);
  if (SECOND_VALUE.test(rest)) return null;
  if (start && Array.isArray(found.value) && !found.value.length) return null;
  return found.value;
}

const WRAPPERS = ["<>", "()", "[]", '""', "''", "“”"];

/** An http(s) address without credentials, or "". Only wrappers that close are taken off: "…/Mercury_(planet)" keeps its own. */
export function sourceUrl(value) {
  if (Array.isArray(value)) return value.map(sourceUrl).find(Boolean) || "";
  if (typeof value !== "string") return "";
  let text = value.trim();
  text = /^\[[^\]\n]*\]\((.+)\)$/.exec(text)?.[1].trim() ?? text;
  while (text.length >= 2 && WRAPPERS.includes(text[0] + text.at(-1))) text = text.slice(1, -1).trim();
  const count = (sign) => text.split(sign).length;
  while (text.endsWith(")") && count(")") > count("(")) text = text.slice(0, -1);
  if (!text || text.length > SOURCE_CHARS || /\s/.test(text) || !/^https?:\/\/[^/?#]/i.test(text)) return "";
  try {
    const url = new URL(text);
    return url.hostname && !url.username && !url.password ? text : "";
  } catch {
    return "";
  }
}

/**
 * The same as it is kept. A reviewer found it somewhere, and from here it goes
 * to the author, to the other one's log and to the page: none of them needs
 * what signs in there.
 */
export const keptSource = (value) => sourceUrl(cleanUrl(sourceUrl(value)));

const line = (value, limit) => (typeof value === "string" ? shorten(value.split(/\s+/).filter(Boolean).join(" "), limit, "…") : "");

/** The marks of a reply, or null when it holds no review. A "wrong" without a source or checked local evidence counts as doubtful. A quote stays as it was written, for the answer is searched for it (`placeMarks`). */
export function readMarks(text, known = () => false, log = null, answer = "") {
  const data = readReply(String(text || ""));
  const given = Array.isArray(data) ? data : data?.marks;
  if (!Array.isArray(given)) return null;
  const marks = [];
  const seen = new Set();
  for (const item of given) {
    if (!item || typeof item !== "object") continue;
    const quote = line(item.quote, QUOTE_CHARS);
    const note = line(typeof item.note === "string" ? withoutSecrets(item.note) : "", NOTE_CHARS);
    let kind = typeof item.kind === "string" ? KIND_OF.get(item.kind.trim().replace(/^["']+|["']+$/g, "").toLowerCase()) : "";
    // As in agent_audit._entry, a quoted step number must still be a step the reviewer saw.
    const number = typeof item.entry === "string" && /^#*\d+$/.test(item.entry.trim()) ? Number(item.entry.trim().replace(/^#+/, "")) : item.entry;
    const entry = Number.isSafeInteger(number) && known(number) ? number : 0;
    if (!(quote || entry) || !note || !kind) continue;
    const source = keptSource(item.source);
    const code = entry && typeof item.code === "string" ? line(item.code.split("\n").find((one) => one.trim()), QUOTE_CHARS) : "";
    if (kind === "wrong" && !source && !(entry && log?.proves?.(entry, item.proof, quote, answer))) kind = "doubtful";
    const key = JSON.stringify([quote, entry, kind, note, source]);
    if (seen.has(key)) continue;
    seen.add(key);
    marks.push({ ...(quote ? { quote } : {}), ...(entry ? { entry } : {}), ...(code ? { code } : {}), kind, note, ...(source ? { source } : {}) });
    if (marks.length === MAX_MARKS) break;
  }
  return given.length && !marks.length ? null : marks;
}

/** What the reviewer says to the person about the answer as a whole. "" from one that gave none: its marks count all the same. */
export function readSummary(text) {
  const { summary } = readReply(String(text || "")) || {};
  if (typeof summary !== "string") return "";
  // Its lines are Markdown and stay lines.
  const lines = withoutSecrets(summary).replace(/\r\n?/g, "\n").replace(/[ \t]+(?=\n|$)/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return shorten(lines, SUMMARY_CHARS, "…");
}

// --- Finding a quote ----------------------------------------------------------

const SAME = new Map([..."“”„«»"].map((char) => [char, '"']).concat([..."‘’‚"].map((char) => [char, "'"]), [..."–—"].map((char) => [char, "-"]), [["\u00a0", " "]]));
/** Markdown and invisible characters: an answer writes "**Yes**," where a reviewer quotes "Yes,". */
const SKIPPED = new Set("*`#>_\u200b\u200c\u200d\u2060\ufeff");
const BULLETS = new Set("-+*•");
const EDGES = " \\t\\r\\n\"'“”„«»‘’…";
const trimEdges = (text) => text.replace(new RegExp(`^[${EDGES}]+|[${EDGES}]+$`, "g"), "");
const COMBINING = /^\p{Mn}$/u;
const WORD = /^[\p{L}\p{N}]$/u;

/** Upper case first, as "ß" and "SS" are the same word; the dotless "ı" is a letter of its own. */
export const fold = (text) => text.replace(/[^ı]/gu, (char) => char.toUpperCase().toLowerCase());

/** `text` without case, Markdown and kinds of quotes or spaces, and for each of its characters where it came from. */
function searchForm(text) {
  const chars = Array.from(text);
  const starts = [];
  chars.reduce((at, char) => { starts.push(at); return at + char.length; }, 0);
  let form = "";
  const origin = [];
  let lineStart = true;
  for (let index = 0; index < chars.length;) {
    const char = chars[index];
    const start = starts[index];
    index += 1;
    // A letter and its accents are one unit, as a quote normalized as a whole has them.
    let unit = SAME.get(char) || char;
    while (index < chars.length && COMBINING.test(chars[index])) {
      unit += chars[index];
      index += 1;
    }
    if (char === "\n") lineStart = true;
    if (SKIPPED.has(char) || (lineStart && BULLETS.has(char) && /^\s$/.test(chars[index] || ""))) continue;
    if (/\s/.test(char)) {
      if (form && !form.endsWith(" ")) {
        form += " ";
        origin.push(start);
      }
      continue;
    }
    lineStart = false;
    const folded = fold(unit.normalize("NFKC"));
    form += folded;
    for (let i = 0; i < folded.length; i += 1) origin.push(start);
  }
  return { form, origin };
}

function anchorForm(anchor) {
  const text = trimEdges(String(anchor || "").normalize("NFKC")).replace(/^\.\.\./, "").replace(/\.\.\.$/, "");
  return searchForm(trimEdges(text)).form.trim();
}

export const charAt = (text, at) => String.fromCodePoint(text.codePointAt(at));
export const charBefore = (text, at) => (at > 1 && /[\udc00-\udfff]/.test(text[at - 1]) ? text.slice(at - 2, at) : text[at - 1]);

function locateIn(message, needle, parts) {
  const { form, origin } = searchForm(message);
  if (form.includes(needle)) parts = [needle];
  else if (parts.length < 2 || Math.min(Array.from(parts[0]).length, Array.from(parts.at(-1)).length) < MIN_QUOTE_CHARS) return null;

  // Interior words may repeat, but the earliest and latest ordered
  // matches must name the same passage.
  let first = form.indexOf(parts[0]);
  if (first < 0) return null;
  let last = first;
  for (let i = 1; i < parts.length; i += 1) {
    last = form.indexOf(parts[i], last + parts[i - 1].length);
    if (last < 0) return null;
  }
  const end = parts.at(-1);
  if (form.lastIndexOf(end) !== last) return null;
  let begin = last;
  for (let i = parts.length - 2; i >= 0; i -= 1) begin = form.lastIndexOf(parts[i], begin - parts[i].length);
  if (begin !== first) {
    // A question can repeat the opening words of the next paragraph.
    const opens = at => {
      let i = origin[at];
      while (i && (message[i - 1] === " " || message[i - 1] === "\t")) i--;
      return !i || message[i - 1] === "\n";
    };
    if (parts.length === 1 || !opens(begin)) return null;
    while (first < begin) {
      if (opens(first)) return null;
      first = form.indexOf(parts[0], first + 1);
    }
  }
  let from = origin[first];
  let to = origin[last + end.length - 1];
  to += charAt(message, to).length;
  while (to < message.length && COMBINING.test(charAt(message, to))) to += charAt(message, to).length;
  // Whole words with the Markdown around them, and the end of the sentence if only that is missing.
  const belongs = (char) => WORD.test(char) || "_*`".includes(char);
  while (from > 0 && belongs(charBefore(message, from))) from -= charBefore(message, from).length;
  while (to < message.length && belongs(charAt(message, to))) to += charAt(message, to).length;
  while (to < message.length && ".!?…\"'“”»’)".includes(message[to])) to += 1;
  return [from, to];
}

const LINK = /\[([^\]\n]+)\]\((?:https?:\/\/|www\.)[^)\s]*\)/g;

/** A reviewer may quote a link by its words, as the reader sees it. */
function visible(text) {
  let shown = "";
  const origin = [];
  const take = (from, to) => {
    shown += text.slice(from, to);
    for (let at = from; at < to; at += 1) origin.push(at);
  };
  let cursor = 0;
  for (const link of text.matchAll(LINK)) {
    take(cursor, link.index);
    take(link.index + 1, link.index + 1 + link[1].length);
    cursor = link.index + link[0].length;
  }
  take(cursor, text.length);
  return { shown, origin };
}

/** Where the quoted passage stands in the answer, or null. Words it holds more than once name no passage. */
export function locateQuote(answer, quote) {
  const needle = anchorForm(quote);
  if (Array.from(needle).length < MIN_QUOTE_CHARS) return null;
  const parts = quote.split(/\s*(?:\.\.\.|…)\s*/).map(anchorForm).filter(Boolean);
  const labelled = visible(answer);
  for (const [text, origin] of [[answer, null], [labelled.shown, labelled.origin]]) {
    if (origin && text === answer) break;
    const span = locateIn(text, needle, parts);
    if (!span || span[1] <= span[0]) continue;
    if (!origin) return span;
    let from = origin[span[0]];
    let to = origin[span[1] - 1] + 1;
    for (const link of answer.matchAll(LINK)) {
      const end = link.index + link[0].length;
      if (link.index <= from && from < end) from = link.index;
      if (link.index < to && to <= end) to = end;
    }
    return [from, to];
  }
  return null;
}

/**
 * The answer as a reviewer read it, without its keys: `text`, and `back`, which
 * takes a place in there to the one in the answer itself. Null where both are
 * the same.
 */
function asRead(answer) {
  const text = withoutSecrets(answer);
  if (text === answer) return null;
  const kept = [];
  const parts = text.split(REMOVED);
  let there = 0, here = 0;
  parts.forEach((part, index) => {
    // The end of the answer is where the last one stands.
    const at = index === parts.length - 1 ? answer.length - part.length : Math.max(answer.indexOf(part, here), here);
    kept.push({ from: there, to: there + part.length, at });
    there += part.length + REMOVED.length;
    here = at + part.length;
  });
  return {
    text,
    back([from, to]) {
      const first = kept.findLast((part) => part.from <= from), last = kept.find((part) => part.to >= to);
      return [first.at + Math.min(from, first.to) - first.from, last.at + Math.max(to, last.from) - last.from];
    },
  };
}

// --- Tables -------------------------------------------------------------------

const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** Where each cell's text begins and ends, between the borders that are not escaped. */
function cellTexts(row, offset) {
  const cells = [];
  let begin = 0;
  for (const border of [...[...row.matchAll(/(?<!\\)\|/g)].map((match) => match.index), row.length]) {
    const part = row.slice(begin, border);
    if (part.trim()) {
      const from = offset + begin + part.length - part.trimStart().length;
      cells.push([from, from + part.trim().length]);
    }
    begin = border + 1;
  }
  return cells;
}

/**
 * The cells a quoted table row names. Reviewers quote its label and the cell
 * they mean and leave out those between; no such text stands in the answer.
 * Two rows that fit name none.
 */
function locateCells(answer, quote) {
  const wanted = quote.split(/(?<!\\)\|/).map(anchorForm).filter(Boolean);
  if (wanted.length < 2) return [];
  const rows = [];
  let offset = 0;
  for (const row of answer.split("\n")) {
    if (row.trimStart().startsWith("|") && !TABLE_RULE.test(row)) {
      const cells = cellTexts(row, offset);
      const forms = cells.map(([from, to]) => anchorForm(answer.slice(from, to)));
      const picked = [];
      for (const part of wanted) {
        const index = forms.findIndex((form, i) => i > (picked.at(-1) ?? -1) && (form === part || (Array.from(part).length >= CELL_PART_CHARS && form.includes(part))));
        if (index < 0) break;
        picked.push(index);
      }
      if (picked.length === wanted.length) rows.push((picked[0] === 0 ? picked.slice(1) : picked).map((index) => cells[index]));
    }
    offset += row.length + 1;
  }
  return rows.length === 1 ? rows[0] : [];
}

// --- The answer's sentences ---------------------------------------------------

const LINE_PREFIX = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/;
/** A source tag may stand between the end of a sentence and the space; it belongs to neither sentence. */
const SENTENCE_SPLIT = /(?<=[.!?…])(["'”’»)\]]*)(?:\[S?\d+(?:\s*,\s*S?\d+)*\])*[ \t]+/gi;
const PICTURES = /^(?:!\[[^\]\n]*\]\(picture:[A-Za-z0-9_-]{1,64}\)\s*)+$/;
const FORMULA_OPENS = /^(?:\$\$|\\\[)/;
const FORMULA_ENDS = /(?:\$\$|\\\])[ \t]*$/;
const ABBREVIATIONS = new Set(("z.b u.a d.h u.u i.d.r ggf bzw ca etc usw vgl evtl inkl exkl nr abb tab bspw dr prof "
  + "mr mrs ms st vs approx e.g i.e cf fig no inc ltd co al jr sr ph.d").split(" "));
const QUANTITIES = new Set("tsd mio mill mrd bn bln".split(" "));
const CURRENCY = /^\s*(?:[$€£¥₹₽₩₺₫₴₦₱₪]|(?:USD|EUR|GBP|CHF|JPY|CNY|RMB|CAD|AUD|NZD|SEK|NOK|DKK|PLN|CZK|HUF|INR)(?![\p{L}\p{N}_]))/iu;
/** "am 10. Oktober", "der 3. Platz": after a short number these words go on with the sentence. */
const ORDINAL_FOLLOWERS = new Set(("januar jänner februar märz marts april mai maj juni juli august september oktober november dezember december "
  + "jan feb mär mrz apr jun jul aug sep sept okt nov dez jahrhundert jahrhunderts jahrtausend platz rang stelle mal "
  + "klasse liga runde etappe spieltag tag woche quartal auflage stock stockwerk etage geburtstag jahrestag lauf").split(" "));
const words = (text) => text.split(/\s+/).filter(Boolean).length;

/** Whether the full stop that ends `fragment` ends no sentence: an abbreviation, an initial, an ordinal. */
function goesOn(fragment, following) {
  const text = fragment.trimEnd();
  if (!text.endsWith(".")) return false;
  const token = /\S+$/.exec(text.slice(0, -1))?.[0].toLowerCase().replace(/^[("'“„«]+|[("'“„«]+$/g, "");
  if (!token) return false;
  if (/^\p{L}$/u.test(token)) return true;
  const word = token.replace(/^\.+|\.+$/g, "");
  if (ABBREVIATIONS.has(word)) return true;
  const next = /^[\s*_~]*(\p{L}+)/u.exec(following)?.[1].toLowerCase();
  if (/^\d{1,3}$/.test(word.replace(/^[*_~]+|[*_~]+$/g, "")) && ORDINAL_FOLLOWERS.has(next)) return true;
  return QUANTITIES.has(word) && CURRENCY.test(following);
}

function sentenceSpans(text) {
  const raw = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_SPLIT)) {
    const end = match.index + match[0].length;
    if (end < text.length && /^\p{Lowercase}/u.test(text.slice(end))) continue;
    raw.push([start, match.index + match[1].length]);
    start = end;
  }
  if (start < text.length) raw.push([start, text.length]);
  const spans = [];
  for (const span of raw) {
    const before = spans.at(-1);
    if (before && (goesOn(text.slice(...before), text.slice(span[0])) || words(text.slice(...span)) < MIN_SENTENCE_WORDS)) before[1] = span[1];
    else spans.push([...span]);
  }
  return spans;
}

function tableCells(row) {
  const borders = [-1];
  for (let at = 0; at < row.length; at += 1) if (row[at] === "|" && /\\*$/.exec(row.slice(0, at))[0].length % 2 === 0) borders.push(at);
  if (borders.length === 1) return [];
  const spans = [...borders, row.length].slice(0, -1).map((border, index) => [border + 1, borders[index + 1] ?? row.length]);
  if (!row.slice(...spans[0]).trim()) spans.shift();
  if (spans.length && !row.slice(...spans.at(-1)).trim()) spans.pop();
  return spans;
}

const isRule = (row, cells) => cells.every((cell) => /^:?-+:?$/.test(row.slice(...cell).trim()));

/** Every sentence and table cell that can carry a mark, as [start, end]. Headings, code and formulas cannot. */
export function sentencesOf(answer) {
  const spans = [];
  const lines = answer.split("\n");
  let fenced = false;
  let formula = false;
  let columns = 0;
  let next = 0;
  const add = (from, text) => {
    const begin = from + text.length - text.trimStart().length;
    spans.push([begin, begin + text.trim().length]);
  };
  lines.forEach((row, index) => {
    const start = next;
    next += row.length + 1;
    const text = row.trim();
    if (/^(?:```|~~~)/.test(text)) {
      fenced = !fenced;
      return;
    }
    if (formula) {
      formula = !FORMULA_ENDS.test(text);
      return;
    }
    if (!fenced && FORMULA_OPENS.test(text)) {
      formula = !FORMULA_ENDS.test(text.slice(2));
      return;
    }
    if (!fenced && text) {
      const cells = tableCells(row);
      const below = lines[index + 1] ?? "";
      const rule = tableCells(below);
      if (cells.length && cells.length === rule.length && isRule(below, rule)) {
        columns = cells.length;
        return;
      }
      if (columns && cells.length) {
        if (!isRule(row, cells)) for (const [from, to] of cells.slice(0, columns)) if (row.slice(from, to).trim()) add(start + from, row.slice(from, to));
        return;
      }
    }
    columns = 0;
    if (fenced || !text || /^[#|]/.test(text) || /^[-*_\s]{3,}$/.test(text) || PICTURES.test(text)) return;
    const prefix = LINE_PREFIX.exec(row)[0].length;
    const content = row.slice(prefix);
    for (const [from, to] of sentenceSpans(content)) if (words(content.slice(from, to)) >= MIN_SENTENCE_WORDS) add(start + prefix + from, content.slice(from, to));
  });
  return spans;
}

/** A sentence as the page shows it, for telling which of several equal ones is meant. */
const shownSentence = (text) => text.trim()
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/\*\*\*|\*\*|___|__|~~|`/g, "").replaceAll("*", "")
  .replace(/(^|[\s(["'])_([^_\n]+)_(?=$|[\s).,;:!?\]"'])/g, "$1$2")
  .replace(/\[S?\d+(?:\s*,\s*S?\d+)*\]/gi, " ")
  .replace(/\s+([.,;:!?])/g, "$1")
  .replace(/[“”„‘’«»]/g, '"').toLowerCase().split(/\s+/).filter(Boolean).join(" ");

const clip = (text, limit) => shorten(text.trim(), limit, "...");

/** The answer's sentences and what a claim says to name one of them. */
export function sentenceIndex(answer) {
  const spans = sentencesOf(answer);
  const anchors = spans.map(([from, to]) => clip(answer.slice(from, to), ANCHOR_CHARS));
  const name = (index) => {
    const shown = shownSentence(anchors[index]);
    return { anchor: anchors[index], sentence_id: index + 1, anchor_occurrence: anchors.slice(0, index).filter((other) => shownSentence(other) === shown).length };
  };
  return { spans, anchors, name };
}

/** `(anchor, occurrence)`, which name a sentence of the answer as a reviewer read it, to what names it in the answer itself, or null. Null for an answer that went out as it is. */
export function sentencesNamed(answer) {
  const read = asRead(answer);
  if (!read) return null;
  const [there, here] = [sentenceIndex(read.text), sentenceIndex(answer)];
  return (anchor, occurrence) => {
    const index = there.anchors.findIndex((one, at) => one === anchor && there.name(at).anchor_occurrence === occurrence);
    if (index < 0) return null;
    const [from, to] = read.back(there.spans[index]);
    const same = here.spans.findIndex((span) => span[0] < to && from < span[1]);
    return same < 0 ? null : here.name(same);
  };
}

/**
 * One reviewer's marks on the sentences of `answer`, in the page's shape:
 * `claims`, one per marked sentence, and `unplaced`, the marks whose words the
 * answer does not hold, holds twice or only where nothing can be marked. A
 * mark that names a step of the work instead goes to `process`; `work` says
 * what that step was (worklog.mjs `place`).
 */
export function placeMarks(answer, model, marks, work = null) {
  const { spans, name } = sentenceIndex(answer);
  const claims = new Map();
  const unplaced = [];
  const process = [];
  const read = asRead(answer);
  const placesIn = (text, quote) => {
    const found = locateQuote(text, quote);
    return found ? [found] : quote.includes("|") ? locateCells(text, quote) : [];
  };
  marks.forEach((mark, at) => {
    let places = read && mark.quote ? placesIn(read.text, mark.quote).map(read.back) : [];
    if (!places.length && mark.quote) places = placesIn(answer, mark.quote);
    const hits = spans.flatMap(([from, to], index) => places.filter((place) => from < place[1] && place[0] < to).map((place) => ({ index, from, to, place })));
    const item = { model, kind: mark.kind, note: mark.note, ...(mark.source ? { source: mark.source } : {}), ...(mark.entry ? { entry: mark.entry } : {}), mark: at + 1 };
    if (!hits.length || hits.length > MAX_MARK_SENTENCES) {
      if (mark.entry) process.push({ ...item, ...(mark.quote ? { quote: withoutSecrets(mark.quote) } : {}), ...work(mark.entry, mark.code) });
      else unplaced.push({ ...item, quote: withoutSecrets(mark.quote) });
      return;
    }
    for (const { index, from, to, place } of hits) {
      if (!claims.has(index)) {
        const { anchor, ...place } = name(index);
        claims.set(index, { anchor, audit: true, kind: mark.kind, agree: [], dissent: [], ...place });
      }
      const claim = claims.get(index);
      const target = clip(answer.slice(Math.max(place[0], from), Math.min(place[1], to)).replace(LINK, "$1"), TARGET_CHARS);
      const said = { ...item, ...(target ? { target } : {}) };
      // Two cells of one row may read alike.
      if (!claim.dissent.some((other) => other.mark === said.mark && other.target === said.target)) claim.dissent.push(said);
      if (severity(mark.kind) > severity(claim.kind)) claim.kind = mark.kind;
    }
  });
  return { claims: [...claims.keys()].sort((a, b) => a - b).map((index) => claims.get(index)), unplaced, ...(work ? { process } : {}) };
}
