/**
 * What is different between two versions of a file, and how two people's
 * changes to the same version become one. Pure functions on bytes and text.
 */

/** Files this large are shown and joined as a whole, never line by line. */
export const MAX_TEXT = 1024 * 1024;
/** Around a changed stretch. */
const CONTEXT = 3;
/** What one answer to the page carries; it draws every line. */
const MAX_LINES = 3000;
const MAX_WIDTH = 2000;
/** Edits looked for in one stretch before it counts as rewritten: time and memory grow with the square. */
const MAX_EDITS = 1000;
/** Pairs of lines tried in one stretch when two changes become one. */
const MAX_TRIED = 1_000_000;

/** The text of a file, or null for one that has no lines a person could read. */
export function textOf(bytes) {
  if (!bytes) return "";
  if (bytes.length > MAX_TEXT || bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Each with its own line end, so joining them gives the file back byte for byte. */
const linesOf = (text) => text.match(/[^\n]*\n|[^\n]+$/g) || [];

/** Same lines get the same number, which makes comparing them cheap. */
function numbered(...texts) {
  const known = new Map();
  return texts.map((lines) => Int32Array.from(lines, (line) => {
    if (!known.has(line)) known.set(line, known.size);
    return known.get(line);
  }));
}

/** Myers' shortest edit within a stretch, as pairs of equal lines; null when it takes too many edits. */
function shortest(a, b, [a0, a1, b0, b1], pairs) {
  const n = a1 - a0;
  const m = b1 - b0;
  const most = Math.min(n + m, MAX_EDITS);
  const reach = new Int32Array(2 * most + 3);
  const mid = most + 1;
  const steps = [];
  for (let d = 0; d <= most; d += 1) {
    steps.push(reach.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach[mid + k - 1] < reach[mid + k + 1]) ? reach[mid + k + 1] : reach[mid + k - 1] + 1;
      while (x < n && x - k < m && a[a0 + x] === b[b0 + x - k]) x += 1;
      reach[mid + k] = x;
      if (x < n || x - k < m) continue;
      let y = m;
      const found = [];
      for (let back = d; back >= 0; back -= 1) {
        const old = steps[back];
        const at = (diagonal) => old[diagonal + back + 1];
        const line = x - y;
        const from = line === -back || (line !== back && at(line - 1) < at(line + 1)) ? line + 1 : line - 1;
        const fromX = back ? at(from) : 0;
        const fromY = back ? fromX - from : 0;
        while (x > fromX && y > fromY) {
          x -= 1;
          y -= 1;
          found.push([a0 + x, b0 + y]);
        }
        x = fromX;
        y = fromY;
      }
      while (found.length) pairs.push(found.pop());
      return true;
    }
  }
  return null;
}

/** Lines that stand exactly once on both sides, in the longest order both share: the places where a stretch can be cut. */
export function anchors(a, b, [a0, a1, b0, b1]) {
  const seen = new Map();
  for (let i = a0; i < a1; i += 1) seen.set(a[i], seen.has(a[i]) ? null : { a: i, b: -1 });
  for (let j = b0; j < b1; j += 1) {
    const one = seen.get(b[j]);
    if (one) seen.set(b[j], one.b < 0 ? { ...one, b: j } : null);
  }
  const both = [...seen.values()].filter((one) => one && one.b >= 0);
  const piles = [];
  for (const one of both) {
    let low = 0;
    let high = piles.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (piles[middle].b < one.b) low = middle + 1; else high = middle;
    }
    one.before = piles[low - 1];
    piles[low] = one;
  }
  const order = [];
  for (let one = piles.at(-1); one; one = one.before) order.push([one.a, one.b]);
  return order.reverse();
}

/** Every pair of lines that stayed the same, in order. */
function same(a, b) {
  const pairs = [];
  const left = [[0, a.length, 0, b.length]];
  while (left.length) {
    let [a0, a1, b0, b1] = left.pop();
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) { pairs.push([a0, b0]); a0 += 1; b0 += 1; }
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) { a1 -= 1; b1 -= 1; pairs.push([a1, b1]); }
    if (a0 === a1 || b0 === b1) continue;
    const cuts = anchors(a, b, [a0, a1, b0, b1]);
    if (!cuts.length) {
      shortest(a, b, [a0, a1, b0, b1], pairs);
      continue;
    }
    for (const [i, j] of [...cuts, [a1, b1]]) {
      left.push([a0, i, b0, j]);
      if (i < a1) pairs.push([i, j]);
      a0 = i + 1;
      b0 = j + 1;
    }
  }
  return pairs.sort((one, other) => one[0] - other[0]);
}

/** Pairs of equal lines that every shortest edit leaves together. In a stretch too large to try them all: none. */
function always(a, b, [a0, a1, b0, b1]) {
  const n = a1 - a0;
  const wide = b1 - b0 + 1;
  if (n * wide > MAX_TRIED) return [];
  if (n + 1 === wide && a.subarray(a0, a1).every((line, i) => line === b[b0 + i])) return Array.from({ length: n }, (_, i) => [a0 + i, b0 + i]);
  // How many lines the parts before and after each place have in common at most.
  const before = new Int32Array((n + 1) * wide);
  const after = new Int32Array((n + 1) * wide);
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1, at = i * wide + 1; j < wide; j += 1, at += 1) before[at] = a[a0 + i - 1] === b[b0 + j - 1] ? before[at - wide - 1] + 1 : Math.max(before[at - wide], before[at - 1]);
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = wide - 2, at = i * wide + j; j >= 0; j -= 1, at -= 1) after[at] = a[a0 + i] === b[b0 + j] ? after[at + wide + 1] + 1 : Math.max(after[at + wide], after[at + 1]);
  }
  const most = after[0];
  const only = new Array(most);
  for (let i = 0; i < n; i += 1) {
    for (let j = 0, at = i * wide; j < wide - 1; j += 1, at += 1) {
      if (a[a0 + i] === b[b0 + j] && before[at] + 1 + after[at + wide + 1] === most) only[before[at]] = only[before[at]] === undefined ? [a0 + i, b0 + j] : null;
    }
  }
  return only.filter(Boolean);
}

/** The pairs that hold whichever of several equal lines somebody took out or added. */
function certain(a, b) {
  const whole = [0, a.length, 0, b.length];
  if (a.length * (b.length + 1) <= MAX_TRIED) return always(a, b, whole);
  const pairs = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...anchors(a, b, whole), [a.length, b.length]]) {
    pairs.push(always(a, b, [i, x, j, y]));
    if (x < a.length) pairs.push([[x, y]]);
    i = x + 1;
    j = y + 1;
  }
  return pairs.flat();
}

/** The stretches that differ: `[from, to, from, to]`, half open, in the lines of both sides. */
function stretches(a, b, pairs = same(a, b)) {
  const found = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...pairs, [a.length, b.length]]) {
    if (x > i || y > j) found.push([i, x, j, y]);
    i = x + 1;
    j = y + 1;
  }
  return found;
}

export function count(before, after) {
  const [a, b] = numbered(linesOf(before), linesOf(after));
  let added = 0;
  let removed = 0;
  for (const [a0, a1, b0, b1] of stretches(a, b)) {
    removed += a1 - a0;
    added += b1 - b0;
  }
  return { added, removed };
}

/**
 * Whether something of what turned `base` into `there` is no longer in `now`.
 * A line that only stands elsewhere by now is still there, and so is one with
 * another line end; empty lines are nobody's work. A deletion counts where
 * nothing was written instead: its lines are back.
 */
export function replaced(base, there, now) {
  const texts = [base, there, now].map((text) => linesOf(text).map((line) => line.trimEnd()));
  const [b, t, n] = numbered(...texts);
  const times = (list) => list.reduce((all, line) => all.set(line, (all.get(line) || 0) + 1), new Map());
  const [inBase, inThere, inNow] = [b, t, n].map(times);
  const stays = new Set(same(t, n).map(([line]) => line));
  return stretches(b, t).some(([b0, b1, t0, t1]) => {
    const own = Array.from({ length: t1 - t0 }, (_, i) => t0 + i).filter((i) => texts[1][i]);
    if (own.length) return own.some((i) => !stays.has(i) && (inNow.get(t[i]) || 0) < inThere.get(t[i]));
    const gone = b.subarray(b0, b1).filter((line, i) => texts[0][b0 + i] && (inThere.get(line) || 0) < inBase.get(line));
    return gone.some((line) => (inNow.get(line) || 0) > (inThere.get(line) || 0));
  });
}

/** Every word a line of its own. */
const inWords = (text) => (text.match(/[\p{L}\p{N}_]+|\S/gu) || []).join("\n");
const indentOf = (line) => line.slice(0, line.length - line.trimStart().length);

/**
 * The same for a file two sides were put together in. Both often add something
 * to the same line, like one more name in a list, and then nothing of either is
 * gone. Words alone cannot tell where they stand: the same number elsewhere
 * would hide that a value was set back. So a changed line that is not there as
 * it was has to be in one line of now, with its words in order.
 */
export function overruled(base, there, now) {
  const texts = [base, there, now];
  if (replaced(...texts.map(inWords))) return true;
  const [was, own, all] = texts.map((text) => linesOf(text).map((line) => line.trimEnd()));
  const times = (lines) => lines.reduce((sums, line) => sums.set(line, (sums.get(line) || 0) + 1), new Map());
  const [before, mine, after] = [was, own, all].map(times);
  const bare = new Set(was.map((line) => line.trimStart()));
  // By word, so that a large file with many changed lines is not gone through once for each.
  const having = new Map();
  for (const line of after.keys()) {
    const one = { indent: indentOf(line), words: inWords(line).split("\n") };
    for (const word of new Set(one.words)) {
      if (!having.has(word)) having.set(word, []);
      having.get(word).push(one);
    }
  }
  return [...mine].some(([line, count]) => {
    if (!line || count <= (before.get(line) || 0) || (after.get(line) || 0) >= count) return false;
    // Only where nothing else was changed in it: a line that moved into a block has its indentation from the other side.
    const indented = bare.has(line.trimStart());
    const wanted = inWords(line).split("\n");
    const few = wanted.map((word) => having.get(word) || []).reduce((least, some) => (some.length < least.length ? some : least));
    return !few.some((other) => {
      if (indented && other.indent !== indentOf(line)) return false;
      let at = 0;
      for (const word of other.words) if (word === wanted[at]) at += 1;
      return at === wanted.length;
    });
  });
}

/**
 * The lines for the page: `[" " | "+" | "-" | "@", text]`. "@" stands for a
 * part left out and names the next line on both sides; `from` does so for the
 * first one.
 */
export function difference(before, after) {
  const old = linesOf(before);
  const now = linesOf(after);
  const lines = [];
  let long = false;
  const put = (kind, line) => {
    const words = line.replace(/\r?\n$/, "");
    long ||= words.length > MAX_WIDTH;
    lines.push([kind, words.slice(0, MAX_WIDTH).toWellFormed()]);
  };
  const found = stretches(...numbered(old, now));
  let from = 1;
  let shown = 0;
  let more = false;
  for (const [index, [a0, a1, b0, b1]] of found.entries()) {
    if ((more = lines.length >= MAX_LINES)) break;
    const start = Math.max(shown, a0 - CONTEXT);
    if (!index) from = start + 1;
    else if (start > shown) lines.push(["@", `${start + 1} ${b0 - (a0 - start) + 1}`]);
    for (let i = start; i < a0; i += 1) put(" ", old[i]);
    for (let i = a0; i < a1; i += 1) put("-", old[i]);
    for (let i = b0; i < b1; i += 1) put("+", now[i]);
    shown = Math.min(old.length, a1 + CONTEXT, found[index + 1]?.[0] ?? Infinity);
    for (let i = a1; i < shown; i += 1) put(" ", old[i]);
  }
  return { lines: lines.slice(0, MAX_LINES), from, cut: long || more || lines.length > MAX_LINES };
}

/**
 * `mine` and `there` both come from `base`. Returns the text with the changes
 * of both, or null where they touch the same place: which one is right only
 * somebody who understands them can tell. `clashes` are those places. Where
 * equal lines leave open which of them one side changed, all of them count as
 * that place: taken for two changes, one deletion would happen twice.
 */
export function join(base, mine, there, split = linesOf) {
  const texts = [base, mine, there].map(split);
  const [b, m, t] = numbered(...texts);
  const edits = [...stretches(b, m, certain(b, m)).map((one) => ({ one, side: 1 })), ...stretches(b, t, certain(b, t)).map((one) => ({ one, side: 2 }))]
    .sort((x, y) => x.one[0] - y.one[0] || x.one[1] - y.one[1]);
  const groups = [];
  for (const { one, side } of edits) {
    const last = groups.at(-1);
    if (last && one[0] <= last.to) {
      last.to = Math.max(last.to, one[1]);
      last.edits.push({ one, side });
    } else groups.push({ from: one[0], to: one[1], edits: [{ one, side }] });
  }
  const moved = [0, 0, 0];
  const clashes = [];
  let text = "";
  let at = 0;
  for (const { from, to, edits: some } of groups) {
    text += texts[0].slice(at, from).join("");
    const [mineHere, thereHere] = [1, 2].map((side) => {
      const start = from + moved[side];
      for (const { one, side: whose } of some) if (whose === side) moved[side] += (one[3] - one[2]) - (one[1] - one[0]);
      return texts[side].slice(start, to + moved[side]).join("");
    });
    const sides = new Set(some.map(({ side }) => side));
    if (sides.size === 1) text += sides.has(1) ? mineHere : thereHere;
    else if (mineHere === thereHere) text += mineHere;
    else clashes.push({ line: from + 1, base: texts[0].slice(from, to).join(""), mine: mineHere, there: thereHere });
    at = to;
  }
  return { text: clashes.length ? null : text + texts[0].slice(at).join(""), clashes };
}
