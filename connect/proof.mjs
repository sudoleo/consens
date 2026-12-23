/**
 * Signatures of the browsers a person has approved at this computer
 * (docs/connect.md, "Unterschrift"). consens passes them through and cannot
 * make them: having the account is not enough to work on this computer.
 */
import { createHash, createPublicKey, randomInt, verify } from "node:crypto";

const HEX32 = /^[0-9a-f]{32}$/;
const SIGN = /^[A-Za-z0-9_-]{86}$/;
/** An uncompressed P-256 key in SPKI is always this long. */
const SPKI_BYTES = 91;
const NAME_CHARS = 60;

/** Control characters, line and paragraph separators, zero width, and everything that turns the direction of writing round. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\u115f\u1160\u3164\uffa0]/gu;

/** Text from elsewhere in one line of a window or a terminal. */
export function plainText(value, limit = NAME_CHARS) {
  const text = (typeof value === "string" ? value.slice(0, limit * 4) : "").normalize("NFC").replace(/\s+/g, " ").replace(UNSEEN, "").trim();
  return text.length > limit ? `${text.slice(0, limit - 1).toWellFormed().trimEnd()}…` : text;
}

/** A command must be read exactly as it will run, so what cannot be seen is shown as its number instead of being left out. */
export const visible = (value) => String(value ?? "").replace(UNSEEN, (sign) => ("\n\t".includes(sign) ? sign : `\\u{${sign.codePointAt(0).toString(16)}}`));

export const sumOf = (data) => createHash("sha256").update(data).digest("hex");

export const keyId = (spki) => sumOf(spki).slice(0, 32);

/** `{id, spki, name}` of what a browser sent, or null when it is no key of the one kind that is accepted. */
export function readBrowser(given) {
  if (!given || typeof given.spki !== "string" || given.spki.length > 200) return null;
  const bytes = Buffer.from(given.spki, "base64");
  if (bytes.length !== SPKI_BYTES || !publicKey(bytes)) return null;
  return { id: keyId(bytes), spki: bytes.toString("base64"), name: plainText(given.name) || "Browser" };
}

function publicKey(bytes) {
  try {
    const key = createPublicKey({ key: bytes, format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails.namedCurve === "prime256v1" ? key : null;
  } catch {
    return null;
  }
}

/** Shown on both sides so that a person approves the browser in front of them. Drawn here: nobody can look for a key that has the same one. */
export function drawCode() {
  const digits = String(randomInt(0, 100_000_000)).padStart(8, "0");
  return `${digits.slice(0, 4)} ${digits.slice(4)}`;
}

/**
 * Beside the line for the terminal on the page, and in the terminal. consens
 * draws the code after it has the key, so no outsider can look for a key with
 * a wanted number.
 */
export function pairingNumber(code, key) {
  const hash = createHash("sha256").update(JSON.stringify(["consens-pair-1", code, key])).digest();
  const digits = String(hash.readUIntBE(0, 6) % 100_000_000).padStart(8, "0");
  return `${digits.slice(0, 4)} ${digits.slice(4)}`;
}

/** What a browser signs: this computer, this request, this text, once. */
export function signedText({ device, action, body, proof }) {
  return JSON.stringify(["consens-access-1", device, action, proof.key, proof.at, proof.nonce, JSON.stringify(body)]);
}

/** The proof in a request and the body without it, or null when there is none of the right form. */
export function takeProof(json) {
  const { proof, ...body } = json;
  const form = (value, pattern) => typeof value === "string" && pattern.test(value);
  if (!proof || !form(proof.key, HEX32) || !form(proof.nonce, HEX32) || !form(proof.sign, SIGN) || !Number.isSafeInteger(proof.at)) return null;
  return { proof, body };
}

export function signedBy(spki, { proof, ...signed }) {
  const key = publicKey(Buffer.from(spki, "base64"));
  return Boolean(key) && verify("sha256", Buffer.from(signedText({ ...signed, proof })), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(proof.sign, "base64url"));
}
