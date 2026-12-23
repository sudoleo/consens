/** What changed between two texts, line by line, for the list under an answer. */
import { anchors } from "./difference.mjs";

/** Beyond so many changed lines in one stretch, finding the shortest way through takes too long. */
const STEPS = 1000;
/** For all stretches of a file together: the time for one grows with the square of its steps. */
const WORK = 6 * STEPS * STEPS;
const AROUND = 3;

const split = (text) => {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

/** Myers' shortest edit: `[" " | "-" | "+", line]` for every line, in order. `exact`: null instead of calling everything replaced where that would take too long. */
export function lineDiff(before, after, { exact = false } = {}) {
  const [a, b] = [split(before), split(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let [endA, endB] = [a.length, b.length];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const same = (lines) => lines.map((line) => [" ", line]);
  const between = middle(a.slice(start, endA), b.slice(start, endB), exact, { work: WORK });
  return between && [...same(a.slice(0, start)), ...between, ...same(a.slice(endA))];
}

const replaced = (a, b) => [...a.map((line) => ["-", line]), ...b.map((line) => ["+", line])];

/** Where the whole takes too many steps, it is cut at the lines that stand once on both sides, and each part looked at alone. */
function middle(a, b, exact, left) {
  if (!a.length || !b.length) return replaced(a, b);
  const found = shortest(a, b, left);
  if (found || exact) return found;
  const cuts = left.work > 0 ? anchors(a, b, [0, a.length, 0, b.length]) : [];
  if (!cuts.length) return replaced(a, b);
  const lines = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...cuts, [a.length, b.length]]) {
    for (const line of middle(a.slice(i, x), b.slice(j, y), false, left)) lines.push(line);
    if (x < a.length) lines.push([" ", b[y]]);
    [i, j] = [x + 1, y + 1];
  }
  return lines;
}

function shortest(a, b, left) {
  const most = Math.min(STEPS, a.length + b.length, Math.floor(Math.sqrt(Math.max(0, left.work))));
  const at = most + 1;
  const reach = new Int32Array(2 * most + 3);
  const trail = [];
  for (let steps = 0; steps <= most; steps += 1) {
    trail.push(reach.slice(at - steps - 1, at + steps + 2));
    for (let k = -steps; k <= steps; k += 2) {
      const down = k === -steps || (k !== steps && reach[at + k - 1] < reach[at + k + 1]);
      let x = down ? reach[at + k + 1] : reach[at + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      reach[at + k] = x;
      if (x >= a.length && x - k >= b.length) {
        left.work -= steps * steps;
        return back(a, b, trail);
      }
    }
  }
  left.work -= most * most;
  return null;
}

function back(a, b, trail) {
  const lines = [];
  let [x, y] = [a.length, b.length];
  for (let steps = trail.length - 1; steps >= 0; steps -= 1) {
    const reach = (k) => trail[steps][k + steps + 1];
    const k = x - y;
    const down = k === -steps || (k !== steps && reach(k - 1) < reach(k + 1));
    const fromX = steps ? (down ? reach(k + 1) : reach(k - 1)) : 0;
    const fromY = steps ? fromX - (down ? k + 1 : k - 1) : 0;
    while (x > fromX && y > fromY && x > 0 && y > 0 && a[x - 1] === b[y - 1]) { x -= 1; y -= 1; lines.push([" ", a[x]]); }
    if (!steps) break;
    if (down) { y -= 1; lines.push(["+", b[y]]); } else { x -= 1; lines.push(["-", a[x]]); }
  }
  return lines.reverse();
}

export const count = (lines) => ({ added: lines.filter(([sign]) => sign === "+").length, removed: lines.filter(([sign]) => sign === "-").length });

/**
 * The changed places with a few lines around them. "@" stands for what is left
 * out and carries the numbers of the next line, old and new. `cut`: there was
 * more than `limit` characters.
 */
export function places(lines, limit = 200_000) {
  const near = new Uint8Array(lines.length);
  lines.forEach(([sign], index) => {
    if (sign !== " ") near.fill(1, Math.max(0, index - AROUND), index + AROUND + 1);
  });
  const shown = [];
  let [old, now, room, gap, from] = [1, 1, limit, false, ""];
  for (const [index, [sign, text]] of lines.entries()) {
    if (near[index]) {
      room -= text.length + 1;
      if (room < 0) return { lines: shown, from, cut: true };
      if (!shown.length) from = `${old} ${now}`;
      else if (gap) shown.push(["@", `${old} ${now}`]);
      shown.push([sign, text]);
      gap = false;
    } else gap = true;
    if (sign !== "+") old += 1;
    if (sign !== "-") now += 1;
  }
  return { lines: shown, from, cut: false };
}
