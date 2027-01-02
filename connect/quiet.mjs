/**
 * Codex has no tool of its own for reading a file: it uses `cat`, `sed -n` and
 * `rg`. Where every command asks first, a person would have to say yes dozens
 * of times to what "Deine Ordner" allows anyway. So a short list of commands
 * that can only read, and only in the folder or in `also`, which it may read as
 * well, goes without a question.
 *
 * Everything not understood here asks. That is the rule for any change, too.
 */
import fs from "node:fs";
import path from "node:path";

import { holdsKeys } from "./secrets.mjs";
import { lies } from "./places.mjs";

const SHELLS = /^(\/usr)?\/bin\/(ba|z|da)?sh$/;

/** One line of shell as lists of words, one per command, or null for anything but plain words, quotes, `|`, `&&` and `;`. */
function words(line) {
  const commands = [[]];
  const pattern = /[ \t]+|(&&|\||;)|((?:'[^']*'|"[^"$`\\!]*"|[\w./:,@+-]|(?<=[\w-])=)+)/gy;
  let end = 0;
  let glued = false;
  for (let found = pattern.exec(line); found; found = pattern.exec(line)) {
    end = pattern.lastIndex;
    const [, sign, word] = found;
    if (sign) {
      if (!commands.at(-1).length) return null;
      commands.push([]);
      commands.at(-1).piped = sign === "|";
    } else if (word) {
      if (glued) return null;
      commands.at(-1).push(word.replace(/'([^']*)'|"([^"]*)"/g, (_, one, two) => one ?? two));
    }
    glued = Boolean(word);
  }
  return end === line.length && commands.at(-1).length ? commands : null;
}

/** What a shell was given to run, out of the one line Codex reports. */
export function script(command) {
  const [, shell, quoted] = /^(\S+) -l?c ('(?:[^']|'\\''|'"'"')*'|"(?:[^"\\$`]|\\["\\$`])*"|[\w./:=,@+-]+)$/s.exec(command) || [];
  if (!shell || !SHELLS.test(shell)) return "";
  if (quoted[0] === "'") return quoted.slice(1, -1).replace(/'\\''|'"'"'/g, "'");
  return quoted[0] === "\"" ? quoted.slice(1, -1).replace(/\\(["\\$`])/g, "$1") : quoted;
}

const NUMBER = /^\d{1,9}$/;
/** `anywhere`: flags count as flags behind a file as well. To the others on a Mac they are one more file there. */
const TOOLS = {
  pwd: { flags: /^$/, most: 0 },
  ls: { flags: /^-[aAlhtrSF1dR]+$/, alone: true },
  cat: { flags: /^-[nbs]+$/ },
  nl: { flags: /^-ba$/ },
  wc: { flags: /^-[lwcm]+$/ },
  head: { flags: /^-\d{1,9}$/, valued: { "-n": NUMBER, "-c": NUMBER } },
  tail: { flags: /^-\d{1,9}$/, valued: { "-n": /^\+?\d{1,9}$/, "-c": NUMBER } },
  sed: { flags: /^-n$/, first: /^\d{1,9}(,(\d{1,9}|\$))?p$/, must: "-n" },
  grep: { flags: /^-[nivlcwFEoqshH]+$/, valued: { "-A": NUMBER, "-B": NUMBER, "-C": NUMBER, "-m": NUMBER }, first: /^/, anywhere: true },
  rg: {
    flags: /^(-[nivlcwFoSsHNu]+|--(hidden|no-heading|line-number|ignore-case|files-with-matches|fixed-strings|smart-case|count|no-ignore|with-filename|heading|word-regexp))$/,
    valued: { "-A": NUMBER, "-B": NUMBER, "-C": NUMBER, "-m": NUMBER, "-g": /^/, "--glob": /^/, "-t": /^\w+$/, "--type": /^\w+$/ }, first: /^/, list: "--files", anywhere: true,
  },
};

function reads(command, folders, cwd) {
  const [name, ...rest] = command;
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : null;
  if (!tool) return false;
  const files = [];
  let lists = false;
  let named = false;
  let { first } = tool;
  for (let i = 0; i < rest.length; i += 1) {
    const word = rest[i];
    if (tool.list === word) {
      // Behind a word it makes a place of that word, which was taken for what to look for.
      if (!first) return false;
      first = null;
      lists = true;
    } else if (word.startsWith("-")) {
      if (named && !tool.anywhere) return false;
      const value = tool.valued && Object.hasOwn(tool.valued, word) ? tool.valued[word] : null;
      if (value) {
        i += 1;
        if (rest[i] === undefined || !value.test(rest[i])) return false;
      } else if (!tool.flags.test(word)) return false;
    } else {
      named = true;
      if (!first) files.push(word);
      else if (!first.test(word)) return false;
      first = null;
    }
  }
  if (first || files.length > (tool.most ?? Infinity) || (tool.must && !rest.includes(tool.must))) return false;
  // Without a file it reads what comes in from the command before, or waits for somebody to type.
  if (!files.length && !command.piped && !tool.alone && !lists && tool.most !== 0) return false;
  // What a search finds below a folder nobody has looked at one by one, and a file there may have a second name.
  const whole = tool.alone || lists;
  // Put together as it stands: `path.resolve` takes a ".." before the link in front of it, the system after.
  return files.every((file) => inside(folders, path.isAbsolute(file) ? file : `${cwd}/${file}`, whole));
}

/** Where it really is, whatever links lead there. A file with a second name may lie elsewhere just as well. */
function inside(folders, file, whole = true) {
  try {
    const real = fs.realpathSync.native(file);
    if (holdsKeys(file) || holdsKeys(real)) return false;
    const stat = fs.statSync(real);
    return (whole || stat.isFile()) && !(stat.isFile() && stat.nlink > 1) && folders.some((folder) => lies(folder, real));
  } catch {
    return false;
  }
}

/** Whether a command, as Codex reports it, can do nothing but read there. */
export function readsOnly(command, { folder, also = [], cwd }) {
  if (process.platform === "win32" || typeof cwd !== "string" || !inside([folder], cwd)) return false;
  const commands = words(script(command));
  return Boolean(commands) && commands.every((one) => reads(one, [folder, ...also], cwd));
}

/** Whether a command does nothing but read, wherever that is. It says when a reviewer has to look, never what may run. */
export function onlyLooks(command) {
  const commands = words(script(command) || command);
  return Boolean(commands) && commands.every(([name, ...rest]) => Object.hasOwn(TOOLS, name) && (!TOOLS[name].must || rest.includes(TOOLS[name].must)));
}
