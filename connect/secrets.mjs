/**
 * Takes keys and passwords out of what a reviewer reads of the work. Nobody
 * asked for them to go to a second provider, and no check needs them. Rather
 * one word too many than one key too few: what is cut says so.
 */
export const REMOVED = "[removed]";

/** The first ones as consens knows them (app/services/agent_memory.py _SECRET_PATTERNS). */
const SHAPES = [
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant|or)?[-_]?[A-Za-z0-9_-]{16,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g,
  /\bcns_(?:live|mem|ops|dev)_[A-Za-z0-9_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];
/** Also where only one end of the key is in the text. */
const KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[^]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|^[^]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const IN_ADDRESS = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@:"']*:[^\s/@"']+@/gi;
/** In a text. An apostrophe belongs to it unless the address ends there, as in `'https://…', 'next'`. */
const ADDRESS = /\b[a-z][a-z0-9+.-]{0,30}:\/\/(?:[^\s"'`<>]|'(?=[^\s"'`<>,;)\]}+\\]))+/gi;
/** `?name=value` without an address in front of it, or behind a character that ended one. */
const PARAMETERS = /[?&#][\w.[\]%-]+=(?:[^\s"'`<>]|'(?=\w))+/g;
/** So deep an address is looked for in an address. What lies deeper goes unseen. */
const DEEPEST = 3;
/** What signs somebody in or signs an address, by the names it has in a query. */
const SIGNS_IN = /^(?:.*[-_.])?(?:token|secret|password|passwd|passwort|pwd|pass|passcode|passphrase|signature|sig|sign|hmac|credentials?|authorization|auth|jwt|otp|ticket|assertion|policy|api[-_]?key|access[-_]?key|private[-_]?key|session[-_]?id)$|(?:token|secret|password|apikey|accesskey|accesskeyid|accessid|sessionid|sessid|keypairid)$/i;
/** Names that often mean something harmless: only what is long enough to be a key counts. */
const MAY_SIGN_IN = /^(?:key|code|session|sid|k|t|s|sk|pk)$/i;
const HEADER = /\b(authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+|bearer\s+)[A-Za-z0-9+/_.=-]{8,}/gi;
/** No name is longer, as no scheme of an address is: without an end to look for, a long word with many dashes would take minutes. */
const NAME = "[\\w-]{0,80}(?:password|passwd|passwort|kennwort|passphrase|passcode|secret|token(?!s)|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?)[\\w-]{0,80}";
/** `name = "value"`, also as JSON. */
const QUOTED = new RegExp(`(\\b${NAME}["']?\\s*(?::=|=>|=|:)\\s*)(["'\`])(?:(?!\\2)[^\\n\\\\]|\\\\.){4,}\\2`, "gi");
/** `NAME=value` and `name: value`. In code the right side is a call, a type or another name, and that stays. */
const BARE = new RegExp(`(\\b${NAME}\\s*(?:=|:)\\s*)([^\\s"'\`,;(){}\\[\\]<>]{4,})(?![(\\w.\\[])`, "gi");
const SPOKEN = /(\b(?:password|passwort|kennwort|passcode)\s+(?:is|ist|lautet)\s+)\S{4,}/gi;
/** `--password value`, `-p value` says too little to be known. */
const OPTION = new RegExp(`(--${NAME}[= ])(?!-)("[^"\\n]*"|'[^'\\n]*'|[^\\s"']+)`, "gi");
const A_WORD = /^(?:true|false|null|none|undefined|string|number|boolean|str|int|bool|bytes|any|optional|required|\$.*|process\..*|os\..*|env\..*|self\..*|this\..*|[A-Za-z_]+\.[A-Za-z_.]+)$/i;
/** Written in one case and without a digit, it is a word of the program: `token = next`. */
const NAMED_IN_CAPITALS = /^[A-Z][A-Z0-9_]*\s*=/;

const decoded = (text) => {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    return text;
  }
};

/** Long and without a word in it: a key by its look, whatever its name. */
const opaque = (value) => /^[\w+/=.~-]{32,}$/.test(value) && (/^[0-9a-f-]+$/i.test(value) || (/\d/.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value)));

function cleanPart(part) {
  const at = part.indexOf("=");
  const [before, value] = [decoded(part.slice(0, at < 0 ? 0 : at)), decoded(part.slice(at + 1))];
  // `#/auth/code=…`, `user[token]=…`
  const [name] = /[\w.-]+(?=\W*$)/.exec(before) || [""];
  const signsIn = at > 0 && ((SIGNS_IN.test(name) && value) || (MAY_SIGN_IN.test(name) && value.length >= 12));
  return signsIn || opaque(value) || holdsMore(value) ? `${part.slice(0, at + 1)}${REMOVED}` : part;
}

let depth = 0;
/** It can hold a whole address of its own, also one without the site. */
function holdsMore(value) {
  if (depth >= DEEPEST) return /[=:]/.test(value);
  depth += 1;
  try {
    return withoutSecrets(value) !== value;
  } finally {
    depth -= 1;
  }
}

/** `a=1&b=2`, also behind a path as in `/auth?code=…`: what has no name behind a value that went still belongs to it. */
function cleanParts(text) {
  let went = false;
  return text.split(/([?&;#])/).map((part, index) => {
    if (index % 2 || !part || part === REMOVED) return part;
    const clean = went && !part.includes("=") ? REMOVED : cleanPart(part);
    went = clean !== part;
    return clean;
  }).join("");
}

/**
 * An address without what is in it to sign in with: its user, its parameters
 * and those of its path and its fragment. What a page is about stays, also in
 * its query, and so does the path itself.
 */
export function cleanAddress(address) {
  const [, scheme = "", authority = "", path, query = "", fragment = ""] = /^([^:/?#]*:\/\/|\/\/)?((?<=\/\/)[^/?#]*)?([^?#]*)(\?[^#]*)?(#[^]*)?$/.exec(address);
  const user = authority.lastIndexOf("@") + 1;
  // `ssh://git@host` names nobody.
  const named = user && (/^https?:/i.test(scheme) || authority.slice(0, user).includes(":"));
  const [place, ...matrix] = path.split(/(?=;)/);
  return scheme + (named ? `${REMOVED}@${authority.slice(user)}` : authority) + place + [matrix.join(""), query, fragment].map(cleanParts).join("");
}

/** What is known to be one address, whatever stands in it: a browser drops the breaks in it as well. */
export const cleanUrl = (url) => withoutSecrets(cleanAddress(String(url ?? "").replace(/[\t\r\n]/g, "").trim()));

export function withoutSecrets(text) {
  let clean = text.replace(KEY_BLOCK, REMOVED).replace(ADDRESS, cleanAddress).replace(PARAMETERS, cleanParts).replace(IN_ADDRESS, `$1${REMOVED}@`).replace(HEADER, `$1${REMOVED}`);
  for (const shape of SHAPES) clean = clean.replace(shape, REMOVED);
  return clean.replace(QUOTED, `$1$2${REMOVED}$2`).replace(OPTION, `$1${REMOVED}`).replace(SPOKEN, `$1${REMOVED}`)
    .replace(BARE, (all, name, value) => (A_WORD.test(value) || (/^[a-z_]+$/i.test(value) && !NAMED_IN_CAPITALS.test(name)) ? all : name + REMOVED));
}

/** Every text of what is about to go to a second provider, however deep it stands. The names of its fields are this program's own. */
export function cleaned(value) {
  if (typeof value === "string") return withoutSecrets(value);
  if (Array.isArray(value)) return value.map(cleaned);
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, one]) => [name, cleaned(one)])) : value;
}

const HOLDS_KEYS = String.raw`\.env(?!\.(?:example|sample|template|dist)\b)(?:\.[\w-]+)*|\.npmrc|\.netrc|\.pgpass|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)|[\w.-]+\.(?:pem|key|p12|pfx|keystore|jks|kdbx)|(?:credentials|secrets?)(?:\.[\w-]+)*\.(?:json|ya?ml|toml|ini|txt)|auth\.json|service[-_]?account[\w-]*\.json`;
const KEY_FILE = new RegExp(`^(?:${HOLDS_KEYS})$`, "i");
const NAMES_KEY_FILE = new RegExp(`(?:^|[\\s/\\\\"'=:])(?:${HOLDS_KEYS})(?=$|[\\s"'|;&)>,:])`, "i");

/** A file that is there to hold keys: of it only the name is told. */
export const holdsKeys = (file) => KEY_FILE.test(String(file).split(/[/\\]/).at(-1));
export const namesKeyFile = (command) => NAMES_KEY_FILE.test(command);
