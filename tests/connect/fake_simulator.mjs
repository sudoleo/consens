/**
 * Stands in for the helper of a simulator (connect/simulator.swift) in the
 * language it speaks: one picture whenever it may send one, still pictures and
 * two elements. What it was told goes, a line each, into the file
 * that is its first argument. The second is the process of the app on its screen.
 */
import fs from "node:fs";
import readline from "node:readline";

const [heard, pid] = process.argv.slice(2);
const SCREEN = { w: 1206, h: 2622 };
let side = 1;
let film = null;
let number = 0;

function send(kind, body) {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(body.length + 1, 0);
  head[4] = kind;
  process.stdout.write(Buffer.concat([head, body]));
}
const say = (words) => send(2, Buffer.from(JSON.stringify(words)));
function picture(header, data) {
  const words = Buffer.from(JSON.stringify(header));
  const size = Buffer.alloc(2);
  size.writeUInt16BE(words.length, 0);
  send(1, Buffer.concat([size, words, Buffer.from(data)]));
}
function next() {
  if (!film?.on) return;
  number += 1;
  picture({ w: film.width, h: Math.round(film.width * SCREEN.h / SCREEN.w), key: number === 1 || !film.video, kind: film.video ? "h264" : "jpeg" }, `picture ${number}`);
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const words = JSON.parse(line);
  fs.appendFileSync(heard, `${line}\n`);
  if (words.t === "want") {
    film = words;
    next();
  } else if (words.t === "seen" || words.t === "again") next();
  else if (words.t === "turn") {
    side = words.way;
    if (words.id) say({ t: "turned", id: words.id, done: true });
  } else if (words.t === "still") {
    const lies = side > 2;
    const scale = Math.min(1, words.longest / SCREEN.h);
    const [w, h] = [Math.round(SCREEN.w * scale), Math.round(SCREEN.h * scale)];
    picture({ still: words.id, w: lies ? h : w, h: lies ? w : h }, "a still picture");
  } else if (words.t === "read") {
    const lies = side > 2;
    say({
      t: "screen", id: words.id, pid: Number(pid), app: "Coffee", w: lies ? 874 : 402, h: lies ? 402 : 874,
      parts: [{ role: "Button", label: "Add a cup", value: "", id: "add", depth: 1, x: 101, y: 200, w: 200, h: 100 }, { role: "TextField", label: "Kind", value: "Espresso", id: "", depth: 1, x: 20, y: 500, w: 362, h: 40 }],
    });
  }
}).on("close", () => process.exit(0));
say({ t: "ready", ...SCREEN });
