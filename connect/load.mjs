/**
 * Who holds the computer's memory: the chats, projects and the browser of this
 * program, and on the person's click the three largest others, with nothing but
 * their name and size. Which programs somebody has open is private. The names
 * are read for that one answer, go to the page that asked and nowhere else: not
 * into a file, not into the log, not to a model.
 */
import { POWERSHELL, run, seconds, system } from "./process.mjs";
import { treeOf } from "./listening.mjs";

const LOOK = 5000;
/** `ps` counts whole seconds, and a server that began right before the question must not pass for a command. */
const STARTS = 2;
const MOST_OTHERS = 3;
/** Less than that is not worth a line. */
const WORTH = 200 * 1024;
const UNITS = { B: 1 / 1024, K: 1, M: 1024, G: 1024 ** 2, T: 1024 ** 3 };
const SHELL = ["-NoProfile", "-NonInteractive", "-Command"];
const CIM = "$now = Get-Date; Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} 0 {2} {3} {4}' -f $_.ProcessId, $_.ParentProcessId, [math]::Round($_.WorkingSetSize / 1024), [math]::Round(($now - $_.CreationDate).TotalSeconds), $_.Name }";

/** Every process as `{pid, parent, group, kb, age}`, its age in seconds, with `named` also its `file`. */
export async function table({ platform = process.platform, execute = run, named = false } = {}) {
  const windows = platform === "win32";
  const { stdout } = windows ? await execute(POWERSHELL, [...SHELL, CIM], { timeout: 4 * LOOK })
    : await execute("/bin/ps", ["-axo", `pid=,ppid=,pgid=,rss=,etime=${named ? ",comm=" : ""}`], { env: { LC_ALL: "C" }, timeout: LOOK });
  return stdout.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*?)\s*$/.exec(line)).filter(Boolean)
    .map(([, pid, parent, group, kb, age, file]) => ({ pid: Number(pid), parent: Number(parent), group: Number(group), kb: Number(kb), age: windows ? Number(age) || 0 : seconds(age), ...(named ? { file } : {}) }));
}

/** `top -l 1 -stats pid,mem`: how much of the memory each one is to answer for, by its pid. */
export const readTop = (text) => new Map(text.split("\n").map((line) => /^\s*(\d+)\*?\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(line)).filter(Boolean)
  .map(([, pid, size, unit]) => [Number(pid), Number(size) * UNITS[unit]]));

/**
 * The same with the sizes that count. What macOS has packed or swapped out is
 * missing from what `ps` says, and on a Mac that struggles that is most of it.
 * `top` knows, but takes a second of work: only for a click and the last resort.
 */
export async function weighed(rows, { platform = process.platform, execute = run } = {}) {
  if (platform !== "darwin") return rows;
  const sizes = readTop((await execute("/usr/bin/top", ["-l", "1", "-stats", "pid,mem"], { env: { LC_ALL: "C" }, timeout: 2 * LOOK }).catch(() => ({ stdout: "" }))).stdout);
  return rows.map((row) => (sizes.has(row.pid) ? { ...row, kb: Math.round(sizes.get(row.pid)) } : row));
}

export const sum = (rows) => rows.reduce((all, { kb }) => all + kb, 0);

/** The whole of a program is what its app is, and what the app started belongs to it. */
const appIn = (file) => /^(.*?\/([^/]+)\.app)(?:\/|$)/.exec(file)?.[2] || "";
/** Parts of macOS, which nobody can end and which nobody wants to read about. */
const OF_MACOS = /^\/(?:System|usr\/(?:libexec|sbin|bin)|sbin|bin|Library\/Apple)\//;
const MAC_APPS = /^\/System\/(?:Applications|Volumes\/Preboot\/Cryptexes\/App\/System\/Applications)\/|^\/System\/Library\/CoreServices\/(?:Finder|Applications)/;
const WEB_OF_SAFARI = /\/com\.apple\.WebKit\.\w+$/;
/** What stands above the programs of a person on Linux and Windows. */
const ABOVE = /^(?:systemd|init|kthreadd|gnome-(?:shell|session.*)|plasma.*|kwin.*|ksmserver|xfce4-(?:session|panel)|cinnamon.*|sddm.*|gdm.*|lightdm.*|dbus.*|Xorg|Xwayland|bash|zsh|fish|sh|login|sshd.*|explorer|services|svchost|wininit|winlogon|userinit|sihost|csrss|smss|cmd|powershell|pwsh|RuntimeBroker)$/i;
const OF_WINDOWS = /^(?:system|registry|memory compression|secure system|system idle process|dwm|lsass|lsaiso|fontdrvhost|msmpeng|ctfmon|taskhostw|searchindexer|searchhost|startmenuexperiencehost|shellexperiencehost|textinputhost|audiodg|spoolsv|conhost)$/i;

const bare = (file) => file.split(/[\\/]/).at(-1).replace(/\.exe$/i, "");

/** What a process belongs to by name, "" for what is the system's. `above(row)` is its parent. */
function nameOf(row, above, platform) {
  if (platform === "darwin") {
    let last = "";
    for (let one = row, steps = 0; one && steps < 30; one = above(one), steps += 1) {
      const app = appIn(one.file);
      if (app) return OF_MACOS.test(one.file) && !MAC_APPS.test(one.file) ? "" : app;
      if (WEB_OF_SAFARI.test(one.file)) return "Safari";
      if (!OF_MACOS.test(one.file)) last = bare(one.file);
    }
    return last;
  }
  let one = row;
  for (let steps = 0; steps < 30; steps += 1) {
    const parent = above(one);
    if (!parent || parent.pid <= 1 || ABOVE.test(bare(parent.file))) break;
    one = parent;
  }
  const name = bare(one.file);
  return ABOVE.test(name) || OF_WINDOWS.test(name) || (platform === "linux" && one.parent === 2) ? "" : name;
}

/** The largest programs beside those in `ours`, as `{name, kb}`. */
export function largest(rows, ours, { platform = process.platform, most = MOST_OTHERS } = {}) {
  const known = new Map(rows.map((row) => [row.pid, row]));
  const above = ({ pid, parent }) => (parent === pid ? null : known.get(parent));
  const found = new Map();
  for (const row of rows) {
    if (ours.has(row.pid)) continue;
    const name = nameOf(row, above, platform);
    // The desktop app this program runs in is no other program.
    if (name && !/^consens\b/i.test(name)) found.set(name, (found.get(name) || 0) + row.kb);
  }
  return [...found].map(([name, kb]) => ({ name, kb })).filter(({ kb }) => kb >= WORTH).sort((a, b) => b.kb - a.kb).slice(0, most);
}

export class Load {
  constructor({ runs, running, looks, platform = process.platform, execute = run }) {
    Object.assign(this, { runs, running, looks, platform, execute });
  }

  table(more = {}) { return table({ ...this, ...more }); }

  weighed(rows) { return weighed(rows, this); }

  /** The programs at work for answers, as `{run, chat, pid}`: a helper's belongs to the chat the person asked in. */
  get working() {
    return [...this.runs.running.values()].filter((run) => run.session?.pid && !run.over).map((run) => ({ run, chat: this.runs.owner(run.chat)?.id || run.chat, pid: run.session.pid }));
  }

  /**
   * What answers have started themselves, such as a build or a test run, with
   * all that came out of it. Whatever was there before the question went out is
   * a server of the person's and no command.
   */
  commands(rows) {
    return this.working.filter(({ run }) => run.sentAt).flatMap(({ run, chat, pid }) => {
      const asked = (Date.now() - run.sentAt) / 1000;
      return rows.filter((row) => row.parent === pid && row.age + STARTS < asked).map((row) => ({ run, chat, pid: row.pid, kb: sum(treeOf(rows, row.pid)) }));
    });
  }

  /** What this program itself has open, the largest first. */
  own(rows) {
    const claimed = new Set();
    const take = (pid) => {
      const tree = treeOf(rows, pid).filter((row) => !claimed.has(row.pid));
      for (const row of tree) claimed.add(row.pid);
      return sum(tree);
    };
    const items = [];
    const chats = new Map();
    for (const { chat, pid } of this.working) chats.set(chat, (chats.get(chat) || 0) + take(pid));
    for (const [id, kb] of chats) {
      const chat = this.runs.store.known(id);
      const main = this.runs.running.get(id);
      items.push({ kind: "chat", id, title: chat?.temporary ? "" : chat?.title || "", ...(main ? { request: main.request } : {}), kb });
    }
    for (const entry of this.running.active) if (entry.pid) items.push({ kind: "project", id: entry.id, chat: entry.chat, title: entry.title, kb: take(entry.pid) });
    const browser = this.looks.pid;
    if (browser) items.push({ kind: "browser", kb: take(browser) });
    const ready = [...this.runs.ready.values()].map(({ session }) => session?.pid).filter(Boolean);
    if (ready.length) items.push({ kind: "ready", kb: ready.reduce((all, pid) => all + take(pid), 0) });
    items.push({ kind: "program", kb: take(process.pid) });
    return { items: items.sort((a, b) => b.kb - a.kb), claimed };
  }

  /** Ends the AI's browser, whoever uses it, or the programs kept ready. Resolves once their memory is free. */
  async free(kind) {
    if (kind === "browser") await this.looks.rest(0, { used: true });
    else {
      this.runs.closeWarm();
      await this.runs.quiet();
    }
  }

  /** For the view on the page. `others`: whether an approved browser asked, which alone gets to see them. */
  async shown({ others = false } = {}) {
    const rows = await this.weighed(await this.table({ named: others }));
    const { items, claimed } = this.own(rows);
    const round = ({ kb, ...rest }) => ({ ...rest, bytes: kb * 1024 });
    return { items: items.map(round), ...(others ? { others: largest(rows, claimed, this).map(round) } : {}) };
  }
}

/** Whether somebody is connected to `port` right now, for instance with a browser of their own. What cannot be read counts as yes. */
export async function visited(port, { platform = process.platform, execute = run, read } = {}) {
  if (!port) return false;
  try {
    if (platform === "linux") return ["tcp", "tcp6"].some((name) => read(name).split("\n").slice(1).some((line) => { const [, local = "", , state] = line.trim().split(/\s+/); return state === "01" && parseInt(local.split(":")[1], 16) === port; }));
    if (platform === "win32") {
      const { code, stdout } = await execute(system("netstat"), ["-ano"], { timeout: LOOK });
      // The word for "connected" is in the language of the system. One that is only waiting to be forgotten has no program any more.
      return code !== 0 || stdout.split("\n").some((line) => { const [kind, local = "", other = "", , pid] = line.trim().split(/\s+/); return kind === "TCP" && local.endsWith(`:${port}`) && !/:0$/.test(other) && pid !== "0"; });
    }
    const { code, stdout, stderr } = await execute("/usr/sbin/lsof", ["-nPw", `-iTCP:${port}`, "-sTCP:ESTABLISHED", "-Fp"], { timeout: LOOK });
    // Without a find it ends with 1 and says nothing.
    return code === 0 ? Boolean(stdout.trim()) : code !== 1 || Boolean(stderr.trim());
  } catch {
    return true;
  }
}
