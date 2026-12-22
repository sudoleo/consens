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
