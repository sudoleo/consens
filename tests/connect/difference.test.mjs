/** What a person sees of a change, and that joining two of them never loses or invents a line. */
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { count, difference, join, MAX_TEXT, overruled, replaced, textOf } from "../../connect/difference.mjs";
import { tempDir } from "./helpers.mjs";

const text = (...lines) => lines.map((line) => `${line}\n`).join("");
const many = (n, name = "line") => Array.from({ length: n }, (_, i) => `${name} ${i + 1}`);

/** Always the same numbers, so a failure can be looked at again. */
function dice(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
}

function edited(roll, lines, words) {
  const out = [...lines];
  for (let i = roll(5); i >= 0; i -= 1) out.splice(roll(out.length + 1), roll(4), ...Array.from({ length: roll(4) }, () => words[roll(words.length)]));
  return out;
}

/** Puts the shown lines back into the old version. */
function apply(before, { lines, from }) {
  const old = before.match(/[^\n]*\n|[^\n]+$/g) || [];
  const out = old.slice(0, from - 1);
  let at = from - 1;
  for (const [kind, words] of lines) {
    if (kind === "@") {
      const next = Number(words.split(" ")[0]) - 1;
      out.push(...old.slice(at, next));
      assert.equal(out.length, Number(words.split(" ")[1]) - 1, "the line number on the new side");
      at = next;
    } else if (kind === "+") out.push(`${words}\n`);
    else {
      assert.equal(old[at], `${words}\n`);
      if (kind === " ") out.push(old[at]);
      at += 1;
    }
  }
  return [...out, ...old.slice(at)].join("");
}

test("a change is shown with three lines around it and what is left out is named", () => {
  const lines = many(30);
  const after = [...lines];
  after[9] = "ten";
  after.splice(20, 1);
  const shown = difference(text(...lines), text(...after));
  assert.equal(shown.from, 7);
  assert.deepEqual(shown.lines.map(([kind]) => kind).join(""), "   -+   @   -   ");
  assert.deepEqual(shown.lines.find(([kind]) => kind === "@"), ["@", "18 18"]);
  assert.deepEqual(count(text(...lines), text(...after)), { added: 1, removed: 2 });
});

test("new, emptied, without a last line end, Windows lines", () => {
  assert.deepEqual(difference("", "a\nb"), { lines: [["+", "a"], ["+", "b"]], from: 1, cut: false });
  assert.deepEqual(difference("a\r\n", ""), { lines: [["-", "a"]], from: 1, cut: false });
  assert.deepEqual(count("a", "a\n"), { added: 1, removed: 1 });
  assert.deepEqual(difference("a\n", "a\n").lines, []);
});

test("what is shown gives the new version back, whatever was changed", () => {
  const roll = dice(7);
  const words = ["", "}", "a", "b", "return", "x = 1"];
  for (let round = 0; round < 800; round += 1) {
    const before = Array.from({ length: roll(40) }, () => words[roll(words.length)]);
    const after = edited(roll, before, words);
    assert.equal(apply(text(...before), difference(text(...before), text(...after))), text(...after), `round ${round}`);
  }
});

test("changes at different places become one text, at the same place they do not", () => {
  const base = text(...many(12));
  const mine = base.replace("line 2\n", "two\n");
  const there = base.replace("line 9\n", "nine\nand more\n");
  assert.equal(join(base, mine, there).text, base.replace("line 2\n", "two\n").replace("line 9\n", "nine\nand more\n"));
  assert.equal(join(base, mine, mine).text, mine);
  const other = join(base, mine, base.replace("line 2\n", "zwei\n"));
  assert.equal(other.text, null);
  assert.deepEqual(other.clashes, [{ line: 2, base: "line 2\n", mine: "two\n", there: "zwei\n" }]);
  assert.equal(join(base, base.replace("line 2\n", "two\n"), base.replace("line 3\n", "")).text, null, "neighbours belong together");
  assert.equal(join("", "a\n", "b\n").text, null);
});

test("joining agrees with git, and never leaves out what one side wrote", { skip: spawnSync("git", ["--version"]).status !== 0 }, (t) => {
  const dir = tempDir(t);
  const roll = dice(11);
  let joined = 0;
  for (let round = 0; round < 120; round += 1) {
    const base = many(14 + roll(20), `r${round}`);
    const [mine, there] = [1, 2].map((side) => text(...edited(roll, base, [`side ${side} a`, `side ${side} b`, `side ${side} c`])));
    const { text: ours, clashes } = join(text(...base), mine, there);
    for (const [name, words] of Object.entries({ mine, base: text(...base), there })) fs.writeFileSync(path.join(dir, name), words);
    const git = spawnSync("git", ["merge-file", "-p", "mine", "base", "there"], { cwd: dir, encoding: "utf8" });
    // Git may cut a clash smaller. Where it sees none, or we see none, both have the same text.
    if (ours !== null && git.status === 0) assert.equal(ours, git.stdout, `round ${round}`);
    if (ours !== null) { joined += 1; assert.equal(git.status, 0, `round ${round} is no agreement for git`); } else assert.ok(clashes.length);
  }
  assert.ok(joined > 20, `${joined} were joined`);
});

const letters = (word) => [...word].map((letter) => `${letter}\n`).join("");

test("what both took out is taken out once, whichever of several equal lines it was", () => {
  assert.equal(join(letters("baccc"), letters("acc"), letters("bacc")).text, letters("acc"));
  for (const [base, mine, there] of [["baccc", "acc", "baccU"], ["bacc", "ac", "bacU"], ["ababb", "aabab", "abab"]]) {
    const { text: ours, clashes } = join(...[base, mine, there].map(letters));
    assert.deepEqual([ours, clashes.length], [null, 1], `${base} ${mine} ${there}`);
  }
});

test("with few different lines there is no text that git would not have written", { skip: spawnSync("git", ["--version"]).status !== 0 }, (t) => {
  const dir = tempDir(t);
  const roll = dice(3);
  let joined = 0;
  for (let round = 0; round < 250; round += 1) {
    const words = [..."abcdef"].slice(0, 2 + roll(4));
    const base = Array.from({ length: roll(12) }, () => words[roll(words.length)]);
    const change = () => {
      const lines = [...base];
      for (let i = roll(3); i >= 0; i -= 1) lines.splice(roll(lines.length + 1), roll(3), ...Array.from({ length: roll(3) }, () => words[roll(words.length)]));
      return text(...lines);
    };
    const [mine, there] = [change(), change()];
    const ours = join(text(...base), mine, there).text;
    if (ours === null) continue;
    joined += 1;
    for (const [name, content] of Object.entries({ mine, base: text(...base), there })) fs.writeFileSync(path.join(dir, name), content);
    const git = spawnSync("git", ["merge-file", "-p", "mine", "base", "there"], { cwd: dir, encoding: "utf8" });
    assert.deepEqual([git.status, ours], [0, git.stdout], `round ${round}: ${JSON.stringify([base.join(""), mine, there])}`);
  }
  assert.ok(joined > 60, `${joined} were joined`);
});

test("large files stay quick, also when everything is different", () => {
  const start = performance.now();
  const lines = many(20_000);
  const after = lines.map((line, i) => (i % 50 ? line : `${line}!`));
  assert.deepEqual(count(text(...lines), text(...after)), { added: 400, removed: 400 });
  const rewritten = difference(text(...many(8000, "a")), text(...many(8000, "b")));
  assert.equal(rewritten.lines.length, 3000);
  assert.ok(rewritten.cut);
  // No line stands only once, so nothing can be cut apart beforehand.
  const [x, y] = [0, 1].map((shift) => text(...Array.from({ length: 6000 }, (_, i) => String((i * 7 + shift * (i % 3)) % 100))));
  assert.ok(count(x, y).added > 0);
  const equal = "x\n".repeat(150_000);
  assert.deepEqual(count(`a\n${equal}a\n`, `b\n${equal}b\n`), { added: 2, removed: 2 });
  assert.ok(performance.now() - start < 1500, `${Math.round(performance.now() - start)} ms`);
});

test("only what has readable lines is text", () => {
  assert.equal(textOf(Buffer.from("ä\n")), "ä\n");
  assert.equal(textOf(Buffer.from("\ufeffa")), "\ufeffa");
  for (const bytes of [Buffer.from([0xff, 0xfe, 0x41]), Buffer.from("a\0b"), Buffer.alloc(MAX_TEXT + 1, 97)]) assert.equal(textOf(bytes), null);
});

test("whether somebody's lines still stand after another one was at the file", () => {
  const base = ["a", "", "b", "c", "d"];
  const cases = [
    ["both are in it", ["a", "", "B", "c", "d"], ["a", "", "B", "c", "D"], false],
    ["only the other one's", ["a", "", "B", "c", "d"], ["a", "", "x", "c", "d"], true],
    ["as it was before", ["a", "", "B", "c", "d"], base, true],
    ["the line went elsewhere", ["a", "", "B", "c", "d"], ["a", "", "c", "d", "B"], false],
    ["one of two lines is gone", ["a", "", "B", "c", "d", "e"], ["a", "", "B", "c", "d"], true],
    ["an equal line is left of two", ["a", "", "a", "b", "c", "d"], ["a", "", "b", "c", "d"], true],
    ["empty lines are nobody's work", ["a", "", "", "", "b", "c", "d"], base, false],
    ["what was deleted is back", ["a", "", "c", "d"], ["a", "", "b", "c", "D"], true],
    ["what was deleted stays away", ["a", "", "c", "d"], ["a", "", "c", "D"], false],
    ["what was moved stays moved", ["a", "", "c", "d", "b"], ["a", "", "c", "D", "b"], false],
    ["nothing is left", ["a", "", "B", "c", "d"], [], true],
  ];
  for (const [name, there, now, gone] of cases) assert.equal(replaced(...[base, there, now].map((lines) => text(...lines))), gone, name);
  assert.equal(replaced("a\nb\n", "a\nB\n", "a\r\nB\r\nc\r\n"), false, "other line ends");
  assert.equal(replaced("", "mine\n", "other\n"), true, "a new file of both");
});

test("in a file two sides were put together in, a line may hold both, and none of them may be set back", () => {
  const cases = [
    ["one more name from each", "use a\nz\n", "use a, b\nz\n", "use a, c, b\nz\n", false],
    ["both words in place of one", "x\n", "theirs\n", "theirs and mine\n", false],
    ["the value is set back, and the same number stands elsewhere", "wait = 30\n", "wait = 60\n", "wait = 45\nagain = 60\n", true],
    ["the indentation is set back", "if a:\n    b()\n    c()\n", "if a:\n    b()\nc()\n", "if a:\n    b()\n    c(1)\n", true],
    ["the indentation stays", "if a:\n    b()\n    c()\n", "if a:\n    b()\nc()\n", "if a:\n    b()\nc(1)\n", false],
    ["the line went into a block of the other side", "b(1)\n", "b(2)\n", "if a:\n    b(2)\n", false],
    ["the line went elsewhere", "a\nb\nc\n", "a\nB 1\nc\n", "a\nc\nd\nB 1\n", false],
    ["a word that was taken out is back", "f(a, b)\n", "f(a)\n", "f(a, b, c)\n", true],
    ["other line ends", "a\nb\n", "a\nB\n", "a\r\nB\r\nc\r\n", false],
  ];
  for (const [name, base, there, now, gone] of cases) assert.equal(overruled(base, there, now), gone, name);
  const large = (line) => Array.from({ length: 25_000 }, (_, i) => `let v${i} = ${i % 9}${line}\n`).join("");
  const start = performance.now();
  assert.equal(overruled(large(""), large(" + a"), large(" + a + b")), false);
  assert.ok(performance.now() - start < 5000, `${Math.round(performance.now() - start)} ms`);
});

test("a difference that ends right at the last line it may have still says there is more", () => {
  const before = Array.from({ length: 4000 }, (_, index) => `line ${index}`);
  const after = before.map((line, index) => (index % 4 ? line : `LINE ${index}`));
  const shown = difference(before.join("\n"), after.join("\n"));
  assert.deepEqual([shown.lines.length, shown.cut], [3000, true]);
  assert.equal(difference(before.slice(0, 40).join("\n"), after.slice(0, 40).join("\n")).cut, false);
});

test("lines of two people that could be joined all still stand in the joined file", () => {
  const roll = dice(11);
  let joined = 0;
  for (let round = 0; round < 1500; round += 1) {
    const base = many(12);
    const sides = ["m", "t"].map((who) => edited(roll, base, many(6, who)));
    const [b, m, t] = [base, ...sides].map((lines) => text(...lines));
    const both = join(b, m, t).text;
    if (both === null) continue;
    joined += 1;
    assert.equal(replaced(b, t, both), false, `round ${round}`);
    assert.equal(replaced(b, m, both), false, `round ${round}`);
  }
  assert.ok(joined > 100, `${joined} rounds could be joined`);
});
