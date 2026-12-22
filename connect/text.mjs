/** What the user reads in the terminal, German or English by the system's language. */
export function language(env = process.env) {
  const set = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  const locale = /^(C|POSIX)?(\.|$)/.test(set) ? Intl.DateTimeFormat().resolvedOptions().locale : set;
  return /^de/i.test(locale) ? "de" : "en";
}

/** `m…k@g…l.com`: enough to recognise one's own account, too little for a log or a stranger. */
export function maskAccount(address) {
  const [, name, host, ending] = /^([^@\s]+)@([^@\s]+)\.([^@.\s]+)$/.exec(address || "") || [];
  if (!name) return "";
  const short = (word) => (word.length < 3 ? `${word[0]}…` : `${word[0]}…${word.at(-1)}`);
  return `${short(name)}@${short(host)}.${ending}`;
}

/** Under an answer whose results are too large, or too many, to be offered there. */
export function keptFiles(names, folder, lang = language()) {
  const code = (value) => `\`${value.replace(/[`\r\n]/g, " ")}\``;
  const shown = names.slice(0, 5).map(code).join(", ");
  const more = names.length - 5;
  if (lang === "de") {
    const files = more > 0 ? `${shown} und ${more} weitere Dateien` : shown;
    return `${files} ${names.length === 1 ? "liegt" : "liegen"} auf deinem Computer im Chat-Ordner ${code(folder)}. Hier herunterladen kannst du Dateien bis 5 MB, höchstens 20 je Antwort.`;
  }
  const files = more > 0 ? `${shown} and ${more} more files` : shown;
  return `${files} ${names.length === 1 ? "is" : "are"} on your computer in the chat folder ${code(folder)}. You can download files up to 5 MB here, at most 20 per answer.`;
}
