/** On a disposable runner. Click the button whose text macOS actually drew. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { sleep, until } from "../../tests/connect/helpers.mjs";
import { family, HERE, hand, handFile, run } from "./measure.mjs";

export const pictures = path.join(HERE, "../target/pictures");
export const executable = app => path.join(app, "Contents/MacOS/consens");
export const start = (app, language, options = {}) => {
  const { limited, ...other } = options;
  // Only this test process sees a read-only system Applications folder.
  const limit = ["-p", '(version 1)(allow default)(deny file-write* (subpath "/Applications"))', executable(app)];
  return spawn(limited ? "/usr/bin/sandbox-exec" : executable(app), [...(limited ? limit : []), "-AppleLanguages", "(" + language + ")"], {
    stdio: ["ignore", "ignore", "inherit"], ...other,
  });
};

export async function picture(child, name, words, click) {
  fs.mkdirSync(pictures, { recursive: true });
  const image = path.join(pictures, name + ".png");
  const visible = await until(async () => {
    await sleep(350);
    assert(child.exitCode === null && !child.signalCode, name + " exited: " + (child.signalCode || child.exitCode));
    return hand("windows", child.pid).split("\n").find(Boolean);
  }, 50_000);
  const [id] = visible.split(" ").map(Number);
  // Give Vision a second scale for closely spaced lines of small system text.
  function read(file, mode, found) {
    const normal = hand(mode, file);
    if (found(normal)) return normal;
    const large = file + ".large.png";
    try {
      run("/usr/bin/sips", ["--resampleWidth", "1600", file, "--out", large]);
      return hand(mode, large);
    } finally {
      fs.rmSync(large, { force: true });
    }
  }
  const matches = text => words.test(text.replace(/\s+/g, " "));
  let text;
  await until(async () => {
    await sleep(650);
    hand("picture", id, image);
    text = read(image, "text", matches);
    return matches(text);
  }, 25_000).catch(() => assert.fail(name + " expected " + words + ", read: " + text));
  assert.equal(hand("icon", image), "consens", name);
  console.log("ok   " + name + " · " + text.replaceAll("\n", " "));
  if (!click) return;
  const target = labels => labels.split("\n").reverse().find(line => click.test(line.slice(line.indexOf(":") + 1)));
  const plain = image + ".plain.png";
  // Re-read the position after the opening animation.
  const window = () => hand("windows", child.pid).split("\n").find(line => line.startsWith(id + " "));
  run("/usr/sbin/screencapture", ["-x", "-o", "-l" + id, plain]);
  const labels = read(plain, "targets", target);
  fs.unlinkSync(plain);
  const button = target(labels);
  assert(button, "Missing " + click + " in " + labels);
  const [u, v] = button.split(":")[0].split(" ").map(Number);
  assert(u > 0 && u < 1 && v > 0.6 && v < 1);
  const [, x, y, width, height] = window().split(" ").map(Number);
  hand("click", x + width * u, y + height * v);
  console.log("clicked " + button);
  if (/erneut prüfen|check again|fortsetzen|continue connecting/i.test(button)) return;
  // Also while the app goes on working. A second click would hide a window that hangs.
  await until(() => child.exitCode !== null || !window(), 2000).catch(() => assert.fail(name + " stays after the click"));
}

/** From the click until the installer ends something is there to see: one window takes over from the other. */
export function follow(child) {
  const seen = promisify(execFile)(handFile(), ["follow", String(child.pid)]).then(({ stdout }) => stdout.trim().split("\n").map(line => line.split(" ").map(Number)));
  return async name => {
    const spans = await seen;
    console.log("windows of " + name + ": " + spans.map(([time, count]) => time + " ms × " + count).join(", "));
    // The first is the start of the program itself, the last its end.
    const first = spans[0][1] === 0 ? spans[0][0] : 0;
    assert(first < 4000, name + " shows nothing for " + first + " ms");
    const gaps = spans.slice(1, -1).filter(([, count]) => !count);
    // One hint follows the other within a third of a second, on a shared Intel Mac within half a one.
    assert(gaps.every(([time]) => time < 1000), name + " leaves the person without a window: " + JSON.stringify(spans));
    assert(spans.at(-1)[1] || spans.at(-1)[0] < 1500, name + " works on without a window: " + JSON.stringify(spans));
    await until(() => !family(child.pid).length && !run("/bin/ps", ["-axwwo", "command="]).includes("--progress"), 5000);
  };
}

const SAYS = {
  prepare: /wird vorbereitet|Preparing/i, install: /wird installiert|Installing/i, update: /wird aktualisiert|Updating/i,
  check: /wird gepr|Checking/i, open: /wird ge.ffnet|Opening/i, restore: /wird wiederhergestellt|Restoring/i,
};

/** Holds the program the installer waits for, so that a fast Mac shows the step as long as a slow one. */
export async function step(child, name, program, { language, appearance, still }) {
  const held = program && Number((await promisify(execFile)(handFile(), ["hold", String(child.pid), program])).stdout);
  try {
    const window = await until(async () => {
      await sleep(50);
      const own = family(child.pid).find(({ name: command }) => command.includes(" --progress"));
      const line = own && hand("windows", own.pid).split("\n").find(Boolean);
      return line && { pid: own.pid, id: Number(line.split(" ")[0]) };
    }, 20_000);
    fs.mkdirSync(pictures, { recursive: true });
    for (const look of ["light", "dark"]) {
      await appearance(look === "dark");
      const image = path.join(pictures, "progress-" + name + "-" + language + "-" + look + (still ? "-still" : "") + ".png");
      let text = "";
      await until(async () => {
        await sleep(200);
        hand("picture", window.id, image);
        text = hand("text", image);
        return SAYS[name].test(text) && hand("shade", image) === look;
      }, 20_000).catch(() => assert.fail(name + " in " + look + ", read: " + text));
      assert(language === "de" ? /wird/.test(text) : !/wird/.test(text), text);
      const other = image + ".next.png";
      await sleep(still ? 1200 : 350);
      hand("picture", window.id, other);
      assert(!fs.readFileSync(image).equals(fs.readFileSync(other)), name + " stands still");
      fs.unlinkSync(other);
    }
    const spoken = hand("spoken", window.pid);
    assert(SAYS[name].test(spoken.split("\n").find(line => line.startsWith("AXStaticText")) || ""), "VoiceOver finds: " + spoken);
    if (!still) assert(SAYS[name].test(spoken.split("\n").find(line => /^AX(Progress|Busy)Indicator/.test(line)) || ""), "VoiceOver finds: " + spoken);
    console.log("ok   " + name + " · " + language + " · " + spoken.replaceAll("\n", " | "));
  } finally {
    await appearance(false);
    if (held) process.kill(held, "SIGCONT");
  }
}

export async function closed(child, limit = 60_000) {
  await until(async () => { await sleep(200); return child.exitCode !== null || child.signalCode; }, limit).catch(error => {
    // Tells an app that still copies and checks from one that hangs or asks something.
    console.error("Still open", hand("windows", child.pid), family(child.pid).map(({ name }) => name));
    throw error;
  });
  assert.equal(child.exitCode, 0);
}
