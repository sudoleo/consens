/** On a disposable runner. Click the button whose text macOS actually drew. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { sleep, until } from "../../tests/connect/helpers.mjs";
import { family, HERE, hand, run } from "./measure.mjs";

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
  if (/erneut prüfen|check again/i.test(button)) return;
  // Also while the app goes on working. A second click would hide a window that hangs.
  await until(() => child.exitCode !== null || !window(), 2000).catch(() => assert.fail(name + " stays after the click"));
}

export async function closed(child, limit = 60_000) {
  await until(async () => { await sleep(200); return child.exitCode !== null || child.signalCode; }, limit).catch(error => {
    // Tells an app that still copies and checks from one that hangs or asks something.
    console.error("Still open", hand("windows", child.pid), family(child.pid).map(({ name }) => name));
    throw error;
  });
  assert.equal(child.exitCode, 0);
}
