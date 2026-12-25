/**
 * What a picture file is and how large the page draws it. Told by its bytes,
 * never by its name: the page shows nothing else as a picture, and it keeps a
 * place of exactly this size until the picture arrives.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

/** As app/core/svg.py and diagram-render.js have them; all three read tests/fixtures/svg_sizes.json. */
const MAX_SVG = 300_000;
const LEAST = 128;
const MOST = 4096;
const PROLOG = /^(?:\uFEFF|\s|<\?xml\b[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE\s+svg\b[^>[]*>)*/i;
const ROOT = /^<svg(?=[\s>])(?:=[\t\n\f\r ]*(?:"[^"]*"|'[^']*')|[^>])*>/;
const LENGTH = /^\s*\+?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*(px|pt|pc|mm|cm|in)?\s*$/i;
const UNITS = { px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
/** Longer sides than this say no more on any screen, and the line would carry them for nothing. */
const LONGEST = 3200;
const CONVERTS = "/usr/bin/sips";
const CONVERT_LIMIT = 15_000;

function length(value) {
  const [, number, power = "", unit = "px"] = LENGTH.exec(value ?? "") || [];
  const found = number ? Number(number + power) * UNITS[unit.toLowerCase()] : NaN;
  return Number.isFinite(found) ? found : NaN;
}

/** `{ width, height }` as the page draws it, or null for what is no picture. */
export function svgSize(source) {
  const tag = ROOT.exec(source.slice(PROLOG.exec(source)[0].length))?.[0];
  if (!tag) return null;
  const given = new Map();
  for (const [, name, , one, two, bare] of tag.slice(4).matchAll(/([^\s=>/"']+)(\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    if (!given.has(name.toLowerCase())) given.set(name.toLowerCase(), one ?? two ?? bare ?? "");
  }
  const box = (given.get("viewbox") || "").trim().split(/[\s,]+/).map(Number);
  const boxed = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 && box[2] / box[3] > 0 && Number.isFinite(box[2] / box[3]);
  const ratio = boxed ? box[2] / box[3] : 2;
  let [width, height] = [length(given.get("width")), length(given.get("height"))];
  if (!(width > 0) && !(height > 0)) [width, height] = boxed ? [box[2], box[3]] : [300, 150];
  else if (!(width > 0)) width = height * ratio;
  else if (!(height > 0)) height = width / ratio;
  if (!Number.isFinite(width) || !Number.isFinite(height)) [width, height] = [300, 150];
  const longer = Math.max(width, height);
  const scale = longer < LEAST ? LEAST / longer : longer > MOST ? MOST / longer : 1;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Whether the picture lies on its side: a phone's camera notes that instead of turning it. */
function sideways(bytes, at, end) {
  if (bytes.toString("latin1", at, at + 6) !== "Exif\0\0") return false;
  const start = at + 6;
  const little = bytes.toString("latin1", start, start + 2) === "II";
  const two = (from) => (from + 2 <= end ? (little ? bytes.readUInt16LE(from) : bytes.readUInt16BE(from)) : 0);
  const four = (from) => (from + 4 <= end ? (little ? bytes.readUInt32LE(from) : bytes.readUInt32BE(from)) : 0);
  const table = start + four(start + 4);
  for (let entry = 0; entry < Math.min(two(table), 200); entry += 1) {
    const from = table + 2 + entry * 12;
    if (two(from) === 0x0112) return two(from + 8) >= 5 && two(from + 8) <= 8;
  }
  return false;
}

function jpegSize(bytes) {
  let turned = false;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const kind = bytes[at + 1];
    if (kind === 0xff) { at += 1; continue; }
    if (kind === 0x01 || (kind >= 0xd0 && kind <= 0xd8)) { at += 2; continue; }
    const size = bytes.readUInt16BE(at + 2);
    if (kind === 0xe1) turned ||= sideways(bytes, at + 4, Math.min(at + 2 + size, bytes.length));
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) {
      const [height, width] = [bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 7)];
      return turned ? { width: height, height: width } : { width, height };
    }
    if (kind === 0xda || size < 2) return null;
    at += 2 + size;
  }
  return null;
}

function webpSize(bytes) {
  const kind = bytes.toString("latin1", 12, 16);
  if (kind === "VP8X") return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  if (kind === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return kind === "VP8 " ? { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff } : null;
}

/** `{ mime, ending, width, height }` of these bytes, or null for what the page draws as no picture. */
export function pictureOf(bytes) {
  const head = bytes.toString("latin1", 0, 16);
  const as = (mime, ending, size) => (size?.width > 0 && size.height > 0 ? { mime, ending, ...size } : null);
  if (bytes.length >= 30) {
    if (head.startsWith("\x89PNG\r\n\x1a\n")) return as("image/png", "png", { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });
    if (head.startsWith("\xff\xd8\xff")) return as("image/jpeg", "jpg", jpegSize(bytes));
    if (/^GIF8[79]a/.test(head)) return as("image/gif", "gif", { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) });
    if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return as("image/webp", "webp", webpSize(bytes));
  }
  const text = bytes.length <= MAX_SVG * 4 ? bytes.toString("utf8") : "";
  return text && text.length <= MAX_SVG && !text.includes("\0") && !/<!ENTITY/i.test(text) ? as("image/svg+xml", "svg", svgSize(text)) : null;
}

/** Kinds no browser but Apple's shows, which a Mac itself can turn into one that all do. */
const foreign = (bytes) => /^(?:II\*\0|MM\0\*|BM)/.test(bytes.toString("latin1", 0, 4)) || /^ftyp(?:heic|heix|mif1|msf1|avif)/.test(bytes.toString("latin1", 4, 12));

/**
 * The same picture smaller or as another kind, for one that is too large for the
 * line or that no browser shows. A Mac has a program for that; elsewhere there
 * is none, and the result is null. `tmp`: a folder only this program looks into.
 */
export function converted(bytes, limit, tmp, { command = CONVERTS } = {}) {
  const known = pictureOf(bytes);
  let size = known;
  if (process.platform !== "darwin" || known?.ending === "svg" || !(known || foreign(bytes))) return null;
  const name = path.join(tmp, `picture-${randomBytes(6).toString("hex")}`);
  const [from, to] = [`${name}.in`, `${name}.out`];
  try {
    fs.writeFileSync(from, bytes, { mode: 0o600, flag: "wx" });
    // A screenshot stays exact as long as that fits; a JPEG has no transparency either.
    const ways = [...(known?.ending === "png" ? [["png"]] : []), ["jpeg", "-s", "formatOptions", "85"], ["jpeg", "-s", "formatOptions", "60"]];
    for (const [kind, ...how] of ways) {
      // It would draw a small one larger as well.
      const smaller = size && Math.max(size.width, size.height) > LONGEST ? ["-Z", String(LONGEST)] : [];
      const { status } = spawnSync(command, ["-s", "format", kind, ...how, ...smaller, from, "--out", to], { stdio: "ignore", timeout: CONVERT_LIMIT, env: {} });
      if (status !== 0) return null;
      const made = fs.readFileSync(to);
      size ||= pictureOf(made);
      if (made.length <= limit && size) return made;
    }
  } catch { /* the disk is full, or the program is gone */ } finally {
    for (const file of [from, to]) fs.rmSync(file, { force: true });
  }
  return null;
}
