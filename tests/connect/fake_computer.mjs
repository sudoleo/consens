/**
 * Stands in for the part of the system that sees and uses the computer
 * (connect/computer_mac.js, computer_windows.cs). How the computer is stands in
 * the file that is its first argument, read anew for each request. What it was
 * told goes, a line each, into the second.
 */
import fs from "node:fs";
import readline from "node:readline";

const [world, heard] = process.argv.slice(2);
/** As in the real one, marks are numbers into what this process read last, whichever chat asked for it. */
let kept = [];
const say = (words) => process.stdout.write(`${JSON.stringify(words)}\n`);

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, do: what, ...more } = JSON.parse(line);
  const now = JSON.parse(fs.readFileSync(world, "utf8"));
  fs.appendFileSync(heard, `${JSON.stringify([what, more, ...(Number.isInteger(more.part) ? [kept[more.part]?.name ?? null] : [])])}\n`);
  if (now.dies === what) process.exit(3);
  if (now.silent === what) return;
  const error = now.errors?.[what];
  if (error) return say({ id, ok: false, error: error[0], detail: error[1] || "" });
  if (what === "parts") kept = now.parts;
  // `then`: what a step changes in this world.
  if (now.then?.[what]) fs.writeFileSync(world, JSON.stringify({ ...now, ...now.then[what], then: null }));
  const marks = [more.part, more.to_part].filter(Number.isInteger);
  if (marks.some((one) => !kept[one])) return say({ id, ok: false, error: "no_part", detail: "" });
  const answers = {
    state: now.state, windows: { screens: now.screens, windows: now.windows }, pointer: { x: 7, y: 8, still: now.still, top: (now.windows.find(({ front }) => front) || now.windows[0])?.id || 0 },
    // `loud`: what only goes with mouse and keyboard.
    ...(more.quiet && now.loud ? { [what]: { quiet: false } } : {}), back: { waits: now.menu === true },
    parts: { parts: now.parts, menus: ["File"], cut: false },
    picture: { x: 100, y: 50, across: 800, down: 600, w: 400, h: 300, data: "UElD", sharp: more.sharp ? { w: 800, h: 600, data: "U0hBUlA=" } : null },
  };
  return say({ id, ok: true, ...(answers[what] || {}) });
}).on("close", () => process.exit(0));
