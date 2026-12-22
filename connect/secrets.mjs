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
const IN_ADDRESS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:"']*:[^\s/@"']+@/gi;
const HEADER = /\b(authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+|bearer\s+)[A-Za-z0-9+/_.=-]{8,}/gi;
const NAME = "[\\w-]*(?:password|passwd|passwort|kennwort|passphrase|passcode|secret|token(?!s)|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?)[\\w-]*";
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

export function withoutSecrets(text) {
  let clean = text.replace(KEY_BLOCK, REMOVED).replace(IN_ADDRESS, `$1${REMOVED}@`).replace(HEADER, `$1${REMOVED}`);
  for (const shape of SHAPES) clean = clean.replace(shape, REMOVED);
  return clean.replace(QUOTED, `$1$2${REMOVED}$2`).replace(OPTION, `$1${REMOVED}`).replace(SPOKEN, `$1${REMOVED}`)
    .replace(BARE, (all, name, value) => (A_WORD.test(value) || (/^[a-z_]+$/i.test(value) && !NAMED_IN_CAPITALS.test(name)) ? all : name + REMOVED));
}

const HOLDS_KEYS = String.raw`\.env(?!\.(?:example|sample|template|dist)\b)(?:\.[\w-]+)*|\.npmrc|\.netrc|\.pgpass|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)|[\w.-]+\.(?:pem|key|p12|pfx|keystore|jks|kdbx)|(?:credentials|secrets?)(?:\.[\w-]+)*\.(?:json|ya?ml|toml|ini|txt)|auth\.json|service[-_]?account[\w-]*\.json`;
const KEY_FILE = new RegExp(`^(?:${HOLDS_KEYS})$`, "i");
const NAMES_KEY_FILE = new RegExp(`(?:^|[\\s/\\\\"'=:])(?:${HOLDS_KEYS})(?=$|[\\s"'|;&)>,:])`, "i");

/** A file that is there to hold keys: of it only the name is told. */
export const holdsKeys = (file) => KEY_FILE.test(String(file).split(/[/\\]/).at(-1));
export const namesKeyFile = (command) => NAMES_KEY_FILE.test(command);
