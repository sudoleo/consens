/** On a disposable runner. Click the button whose text macOS actually drew. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { sleep, until } from "../../tests/connect/helpers.mjs";
import { HERE, hand, run } from "./measure.mjs";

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
  const [id, x, y, width, height] = visible.split(" ").map(Number);
  let text;
  await until(async () => {
    await sleep(650);
    hand("picture", id, image);
    text = hand("text", image);
    return words.test(text.replace(/\s+/g, " "));
  }, 25_000).catch(() => assert.fail(name + " expected " + words + ", read: " + text));
  assert.equal(hand("icon", image), "consens", name);
  console.log("ok   " + name + " · " + text.replaceAll("\n", " "));
  if (!click) return;
  const plain = image + ".plain.png";
  run("/usr/sbin/screencapture", ["-x", "-o", "-l" + id, plain]);
  const labels = hand("targets", plain).split("\n");
  fs.unlinkSync(plain);
  const button = labels.reverse().find(line => click.test(line.slice(line.indexOf(":") + 1)));
  assert(button, "Missing " + click + " in " + labels.join(" | "));
  const [u, v] = button.split(":")[0].split(" ").map(Number);
  assert(u > 0 && u < 1 && v > 0.6 && v < 1);
  hand("click", x + width * u, y + height * v);
  console.log("clicked " + button);
}

export async function closed(child) {
  await until(async () => { await sleep(200); return child.exitCode !== null || child.signalCode; }, 60_000);
  assert.equal(child.exitCode, 0);
}
