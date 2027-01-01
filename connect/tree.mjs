/**
 * Worktrees of the person's project: a folder of its own for a chat, on a
 * branch of its own, in the project's own repository. What is committed there
 * is in the project's Git at once and stays when the folder goes.
 *
 * As anywhere in this program, the repository names no program that then runs:
 * no hook, no filter of its own, no address it would fetch from. A repository
 * that cannot be checked out without one gets no worktree (`fit`), and the
 * chat a copy instead (project.mjs).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { BRANCH, gitOf } from "./folder.mjs";
import { childEnv } from "./policy.mjs";
import { endTree } from "./process.mjs";
import { COMMIT, Names, output, parts, pending, QUIET, selfContained } from "./repository.mjs";
import { readPlain } from "./workspace.mjs";

/** Branches of this program's begin like this, so that everybody sees whose they are. */
const OWN = "consens";
/** A large project takes its time to be written out. */
const PATIENCE = 10 * 60_000;
const LOG_BYTES = 16 * 1024 * 1024;
const MOST_LOOSE = 500;
/** What `git lfs install` writes. It reads and writes what Git itself keeps of a file, and nothing else. */
const LFS = { clean: "git-lfs clean -- %f", smudge: "git-lfs smudge -- %f", process: "git-lfs filter-process", required: "true" };
/** Filled by installs and test runs, by the name alone. Where Git does not ignore them, nobody misses what is new there. A file in any other folder that is not compared can be somebody's work. */
const FILLED = /^(?:node_modules|bower_components|__pycache__|venv|\.venv|site-packages|\.tox|\.(?:mypy|pytest|ruff|parcel)[_-]cache|\.gradle|\.next|\.nuxt|\.turbo|\.cache|DerivedData)$/;
/** What a repository can say that would run a program or go elsewhere as soon as somebody fetches. */
const REACHES = /^(?:core\.(?:sshcommand|gitproxy|askpass)|credential\.|protocol\.|url\.|ssh\.|remote\..*\.(?:uploadpack|vcs|proxy)|http\.(?:.*\.)?(?:proxy|curloptresolve|cookiefile|sslcert|sslkey|sslcainfo|sslcapath|sslverify|sslbackend|extraheader|delegation)$)/;
/** So long a new worktree waits for what the server has. Without it, it begins with what is known here. */
const FETCH_PATIENCE = 20_000;
const MOST_BRANCHES = 1000;
/** A commit or a merge can ask the person's own program for a signature. */
const WRITE_PATIENCE = 2 * 60_000;
/** What a repository can say that would run a program as soon as somebody commits or merges. */
const WRITES = /^(?:gpg\.(?:.*\.)?(?:program|defaultkeycommand)$|merge\..*\.driver$|core\.attributesfile$)/;
/** Those a commit would ask first. */
const HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg"];
/** How `git status` calls a file two sides changed. */
const UNMERGED = /^(?:DD|AU|UD|UA|DU|AA|UU)$/;
/** Larger files count by size and time. */
const STAMPED_BYTES = 8 * 1024 * 1024;
const MOST_NAMED = 50;
const FOLDED = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

/** What a chat is about, as a part of a branch's name. */
export function slug(title) {
  const plain = String(title || "").normalize("NFC").toLowerCase().replace(/[äöüß]/g, (letter) => FOLDED[letter]).normalize("NFKD").replace(/\p{M}+/gu, "");
  return plain.replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "") || "chat";
}

/** Whether this line of `git status` names a new file in such a folder. */
const filled = (line) => line.startsWith("??") && line.slice(3).split("/").some((part) => FILLED.test(part));
const problem = (code) => Object.assign(new Error(code), { code });
/** Below what is a file by now there is nothing. */
const statAt = (file) => {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code === "ENOTDIR") return undefined;
    throw error;
  }
};
/** Where Git writes over files it has to look at them closely: size and time alone can be those of another version. */
const CLOSELY = ["-c", "core.checkStat=default", "-c", "core.trustctime=true"];
// On Windows even ctime can stay the same after a save. Re-enter only the
// affected blobs in the private index so Git checks the bytes, keeping staged
// content and never changing the person's index if a check fails.
async function recheck(ask, names, listed) {
  if (process.platform !== "win32" || !names.size) return;
  const entries = listed || parts(await ask("ls-files", "-v", "--stage", "-z"));
  let args = [], size = 0;
  for (const line of entries) {
    const tab = line.indexOf("\t"), name = line.slice(tab + 1);
    if (!names.has(name)) continue;
    const match = /^H (100644|100755|120000) ([0-9a-f]+) 0$/.exec(line.slice(0, tab));
    if (!match) throw Object.assign(problem("merge_open"), { files: [name] });
    const spec = [match[1], match[2], name].join(",");
    // Stay below the Windows command line limit, including quotes.
    if (args.length && size + spec.length > 16000) {
      await ask("update-index", ...args);
      args = [];
      size = 0;
    }
    args.push("--cacheinfo", spec);
    size += spec.length + 20;
  }
  if (args.length) await ask("update-index", ...args);
}

/** Git looked at everything first, and wrote nothing. */
const DECLINED = /cannot merge|cannot bind|not uptodate|would be (?:overwritten|removed)|would lose/i;
const AT_ONCE = 500;
const NOTHING_NEW = Symbol("nothing new");
const said = (file) => {
  try {
    return fs.lstatSync(file).isFile() ? fs.readFileSync(file, "utf8").trim() : "";
  } catch {
    return "";
  }
};

/**
 * The commits that were made where this log was written and that nothing made
 * there took the place of. null where it cannot be read.
 */
function madeIn(git, name) {
  const log = readPlain(git, path.join("logs", ...name.split("/")), LOG_BYTES);
  if (!log) return [];
  if (!log.bytes) return null;
  const made = new Set();
  for (const line of log.bytes.toString("utf8").split("\n")) {
    if (!line) continue;
    const [from, to] = line.split(" ", 2), how = line.slice(line.indexOf("\t") + 1);
    if (!COMMIT.test(from) || !COMMIT.test(to)) return null;
    if (!/^(?:commit|cherry-pick|revert|merge|am)\b/.test(how)) continue;
    if (how.startsWith("commit (amend)")) made.delete(from);
    made.add(to);
  }
  return [...made];
}

export class Trees {
  constructor(repository) {
    this.repository = repository;
    this.turns = new Map();
    this.hooks = new Map();
  }

  /** The person's Git in the repository itself, with nothing of the repository's own running. `reach`: this one may ask the server the repository came from. */
  async git(common, args, { reach = false, env: extra = {}, ...more } = {}) {
    const env = { ...childEnv(), GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_LFS_SKIP_SMUDGE: "1", LC_ALL: "C", ...await this.unhooked(common), ...extra };
    // Git LFS takes what lies here and fetches nothing. Should it ask all the same, the repository names no program for that.
    const silent = reach ? [] : ["-c", "core.sshCommand=false", "-c", "core.askPass=", "-c", "credential.helper="];
    return output(this.repository.program, [`--git-dir=${common}`, ...QUIET, ...silent, ...args], { cwd: common, env, ...more });
  }

  /** Everything Git would go by in this repository whose name begins like one of these, as `[key, value]`. */
  async said(common, begins) {
    const env = { ...childEnv(), LC_ALL: "C" };
    const listed = await output(this.repository.program, [`--git-dir=${common}`, "config", "--includes", "--null", "--get-regexp", `^(${begins})`], { cwd: common, env }).catch((error) => {
      if (error.exit === 1) return "";
      throw error;
    });
    return parts(listed).map((one) => { const at = one.indexOf("\n"); return at < 0 ? [one, "true"] : [one.slice(0, at), one.slice(at + 1)]; });
  }

  /** Newer versions of Git also run hooks that stand in its settings, and no folder of hooks turns those off. Each is named to be off, in the environment, for a name can have any sign. */
  async unhooked(common) {
    const known = this.hooks.get(common);
    if (known && Date.now() - known.at < 5000) return known.env;
    const names = [...new Set((await this.said(common, "hook\\.")).map(([key]) => /^hook\.(.+)\.[^.]+$/s.exec(key)?.[1]).filter(Boolean))];
    const env = names.length ? { GIT_CONFIG_COUNT: String(names.length), ...Object.fromEntries(names.flatMap((name, at) => [[`GIT_CONFIG_KEY_${at}`, `hook.${name}.enabled`], [`GIT_CONFIG_VALUE_${at}`, "false"]])) } : {};
    this.hooks.set(common, { at: Date.now(), env });
    return env;
  }

  /** One after the other in each repository. */
  async alone(common, work) {
    const mine = (this.turns.get(common) || Promise.resolve()).then(work);
    const over = mine.catch(() => {});
    this.turns.set(common, over);
    try {
      return await mine;
    } finally {
      if (this.turns.get(common) === over) this.turns.delete(common);
    }
  }

  /** What a worktree of this project would begin with, `{git, common, commit}`, or null where it cannot have one. */
  async fit(project) {
    const { repository } = this;
    if (!repository?.program) return null;
    const found = gitOf(project, repository.home);
    if (found?.root !== project || !selfContained(found.common)) return null;
    const { commit } = new Names(found).head;
    if (!commit) return null;
    for (const file of new Set([path.join(found.common, "config"), path.join(found.common, "config.worktree"), path.join(found.git, "config.worktree")])) {
      if (fs.existsSync(file) && !await this.plain(file)) return null;
    }
    const listed = await repository.inside(project, (ask) => ask("ls-files", "--stage", "-z"));
    // A project within this one has a repository of its own, which would be missing.
    if (listed === null || parts(listed).some((line) => line.startsWith("160000 ")) || await this.filtered(found)) return null;
    return { git: found.git, common: found.common, commit };
  }

  /** Whether the project has files that go through a filter of the person's own settings. Nothing here could tell such a file from a changed one. */
  async filtered({ git, common, root }) {
    const names = new Set((await this.said(common, "filter\\.")).map(([key]) => /^filter\.(.+)\.[^.]+$/s.exec(key)?.[1]).filter((name) => name && name !== "lfs"));
    if (!names.size) return false;
    // A name that cannot stand in a question about it cannot stand in a list of attributes either.
    const asked = [...names].filter((name) => /^[\w.-]+$/.test(name)).map((name) => `:(top,attr:filter=${name})`);
    if (!asked.length) return false;
    return Boolean(await this.git(common, ["ls-files", "-z", "--", ...asked], { cwd: root, env: { GIT_DIR: git, GIT_WORK_TREE: root, GIT_INDEX_FILE: path.join(git, "index") } }));
  }

  /** What the repository says of its branches and servers. Resolves to `{remotes, settings, reaches}`; `reaches`: whether it may be asked for what is new there. */
  async servers(common) {
    const { repository } = this, settings = await repository.settings(common, repository.tmp());
    const remotes = [...settings.keys()].map((key) => /^remote\.(.+)\.url$/.exec(key)?.[1]).filter((name) => name && /^[\w][\w./-]*$/.test(name) && !name.includes(".."));
    const listed = [];
    for (const file of [path.join(common, "config"), path.join(common, "config.worktree")]) {
      if (fs.existsSync(file)) listed.push(...parts(await output(repository.program, ["config", "--file", file, "--includes", "--null", "--name-only", "--list"], { cwd: repository.tmp(), env: { ...childEnv(), GIT_DIR: repository.tmp() } })));
    }
    return { remotes, settings, reaches: !listed.some((key) => REACHES.test(key)) };
  }

  /**
   * What a new worktree begins with: `base`, or the branch the project is on,
   * with `main` the server's main one, as the server has it by now. Resolves to `{commit, ref, name, lacks}`.
   * `ref` is where it was read, "" for none, `name` the branch it is meant to go
   * into, and `lacks` how many commits the project's own branch has beside it.
   * Where nobody can be asked it is what is known here.
   */
  async from({ git, common, commit: head }, { base = "", main = false, over = () => false, fetch = true } = {}) {
    let names = new Names({ git, common });
    const { remotes, settings, reaches } = await this.servers(common);
    const wish = base || (main && await this.first(common, names, remotes)) || names.head.branch, is = (ref) => (BRANCH.test(`ref: refs/heads/${ref}`) ? ref : "");
    if (!is(wish)) {
      if (base) throw problem("base_gone");
      return { commit: head, ref: "", name: "", lacks: 0 };
    }
    const own = names.commit(`refs/heads/${wish}`), sorted = [...remotes].sort((a, b) => b.length - a.length);
    const merges = /^refs\/heads\/(.+)$/.exec(settings.get(`branch.${wish}.merge`) || "")?.[1], tracks = settings.get(`branch.${wish}.remote`);
    const apart = sorted.find((name) => wish.startsWith(`${name}/`));
    const [remote, name] = own && remotes.includes(tracks) && merges ? [tracks, merges] : !own && apart ? [apart, wish.slice(apart.length + 1)] : ["origin", wish];
    let far = "", fetched = false;
    if (remotes.includes(remote) && is(name) && name !== "HEAD") {
      const ref = `refs/remotes/${remote}/${name}`;
      if (fetch && reaches && this.plainAddress(settings.get(`remote.${remote}.url`))) fetched = await this.fetch(common, remote, name, over);
      names = new Names({ git, common });
      // One the server no longer has can still be written down here.
      far = fetched === null ? "" : names.commit(ref);
      if (far && !own) return { commit: far, ref, name, lacks: 0 };
      const has = (one, two) => this.git(common, ["merge-base", "--is-ancestor", one, two]).then(() => true, () => false);
      if (far && own && far !== own && !await has(far, own)) {
        const ahead = Number(await this.git(common, ["rev-list", "--count", own, "--not", far]).catch(() => "")) || 0;
        // What only stands here is newer than a server nobody could ask.
        if (fetched || !ahead) return { commit: far, ref, name, lacks: ahead };
      }
    }
    // What a pull request goes into has the server's name for it.
    if (own) return { commit: own, ref: far === own ? `refs/remotes/${remote}/${name}` : `refs/heads/${wish}`, name: wish, ...(far && name !== wish ? { far: name } : {}), lacks: 0 };
    if (base) throw problem("base_gone");
    return { commit: head, ref: "", name: "", lacks: 0 };
  }

  /** An address Git goes to by itself. Others name a program for the way. */
  plainAddress(url) { return Boolean(url) && !url.startsWith("-") && !/^[\w+.-]*::/.test(url) && (!/^[\w+.-]+:\/\//.test(url) || /^(?:https?|ssh|git|file):\/\//i.test(url)); }

  /** Whether the server's branch is here as it is there now, or null where it has none like this. */
  async fetch(common, remote, name, over) {
    let child;
    const until = Date.now() + FETCH_PATIENCE, waits = setInterval(() => {
      if (!child || (!over() && Date.now() <= until)) return;
      clearInterval(waits);
      // Whoever it asked for a login can hang longer than Git itself.
      endTree(child.pid, 2000);
    }, 250);
    // No window and no question: nobody sits there to answer. Whoever chose another program for the way has said how.
    const own = process.platform === "win32" || (await this.said(common, "core\\.sshcommand$")).length ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" };
    const env = { SSH_ASKPASS_REQUIRE: "never", GIT_ASKPASS: "", GCM_INTERACTIVE: "never", ...own, ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) };
    try {
      await this.alone(common, () => this.git(common, ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-auto-maintenance", "--no-write-fetch-head", "--", remote, `+refs/heads/${name}:refs/remotes/${remote}/${name}`],
        { reach: true, patience: 0, begun: (one) => { child = one; }, env }));
      return true;
    } catch (error) {
      if (over()) throw problem("cancelled");
      this.repository.log(`git fetch: ${error.exit ?? error.code ?? error.name}`);
      return /couldn't find remote ref/i.test(error.said || "") ? null : false;
    } finally {
      clearInterval(waits);
    }
  }

  /** The branch the server calls its main one, by the name it has here, or "". */
  async first(common, names, remotes) {
    if (!remotes.includes("origin")) return "";
    const ref = (await this.git(common, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).catch(() => "")).trim(), name = ref.slice("refs/remotes/origin/".length);
    if (!ref.startsWith("refs/remotes/origin/") || !BRANCH.test(`ref: refs/heads/${name}`)) return "";
    return names.commit(`refs/heads/${name}`) ? name : names.commit(ref) ? `origin/${name}` : "";
  }

  /**
   * The branches a new worktree can begin with, those last worked on first:
   * `{current, first, names}`. One that only the server has is named with it.
   * `first`: the one it begins with where nobody chose another.
   */
  async branches({ git, common }) {
    const names = new Names({ git, common }), { remotes } = await this.servers(common);
    const listed = (await this.git(common, ["for-each-ref", `--count=${MOST_BRANCHES * 4}`, "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"])).split("\n").filter(Boolean);
    const own = new Set(listed.filter((ref) => ref.startsWith("refs/heads/")).map((ref) => ref.slice(11)));
    const there = listed.filter((ref) => ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")).map((ref) => ref.slice(13)).filter((ref) => {
      const remote = remotes.find((one) => ref.startsWith(`${one}/`));
      return remote && !own.has(ref.slice(remote.length + 1));
    });
    const { branch } = names.head;
    return { current: branch, first: await this.first(common, names, remotes) || branch, names: [...[...own].filter((name) => name !== branch), ...there].slice(0, MOST_BRANCHES) };
  }

  /** Whether these settings name no program to write files with, no other folder, and no part of the project that is not here. */
  async plain(file) {
    const { repository } = this, cwd = repository.tmp();
    const listed = parts(await output(repository.program, ["config", "--file", file, "--includes", "--null", "--list"], { cwd, env: { ...childEnv(), GIT_DIR: cwd } }));
    return listed.every((one) => {
      const at = one.indexOf("\n"), key = at < 0 ? one : one.slice(0, at), value = at < 0 ? "true" : one.slice(at + 1);
      const [, how] = /^filter\.lfs\.(\w+)$/.exec(key) || [];
      if (/^filter\./.test(key)) return Boolean(how) && LFS[how] === value;
      if (/^lfs\.(?:customtransfer\.|standalonetransferagent$|extension\.)|^includeif\.|^core\.worktree$|^extensions\.partialclone$|\.promisor$|\.partialclonefilter$/.test(key)) return false;
      return !/^core\.(?:bare|sparsecheckout)$/.test(key) || /^(?:false|no|off|0|)$/i.test(value);
    });
  }

  /** A name no branch has yet, and none that has it as a folder or lies above it. A disk can take `Work` and `work` for one. */
  free(common, title) {
    const taken = [...new Names({ git: common, common }).refs("heads")].map((ref) => ref.slice(11).toLowerCase());
    const blocked = (name) => taken.some((one) => one === name || one.startsWith(`${name}/`) || name.startsWith(`${one}/`));
    // Where a branch is called like the first part itself, none can lie below it.
    const start = `${OWN}${taken.includes(OWN) ? "-" : "/"}${slug(title)}`;
    for (let at = 1; ; at += 1) {
      const name = at === 1 ? start : `${start}-${at}`;
      if (!blocked(name)) return name;
    }
  }

  /** What stands in the log of a branch this program made for the copy `id`. */
  static mark(id) { return `consens: made for ${id}`; }

  /** How the log of a branch begins: `{first, how, only}`. `first`: with its making, for Git throws old lines away. `only`: nothing happened to it since. */
  log(common, branch) {
    const lines = ((BRANCH.test(`ref: refs/heads/${branch}`) && readPlain(common, path.join("logs", "refs", "heads", ...branch.split("/")), LOG_BYTES)?.bytes?.toString("utf8")) || "").split("\n").filter(Boolean), [line = ""] = lines;
    return { first: /^0+ /.test(line), how: line.slice(line.indexOf("\t") + 1), only: lines.length === 1 };
  }

  /** The copy this program made a branch for, or "". It stays the same when the branch goes on with the next worktree. */
  whose(common, branch) {
    const { how } = this.log(common, branch), mark = Trees.mark("");
    return how.startsWith(mark) ? how.slice(mark.length) : "";
  }

  /** For the next worktree on this branch: whose it was, `{by}` or nothing. */
  owner({ common, branch: first, by }, branch) {
    const whose = (branch === first && by) || this.whose(common, branch);
    return whose ? { by: whose } : {};
  }

  /** Whether it is the one made for this copy, also where this program ended before it could write that down. Without `id`: for any. One that somebody deleted and made anew has another log. */
  created(common, branch, id) {
    const whose = this.whose(common, branch);
    return id ? whose === id : Boolean(whose);
  }

  /** Whether a server has a branch of this name, as far as it is known here. */
  shared(common, name) { return Boolean(name) && [...new Names({ git: common, common }).refs("remotes")].some((ref) => ref.split("/").slice(3).join("/") === name); }

  /** Whether this branch ever stood at this commit. */
  logged(common, branch, commit) {
    return Boolean(readPlain(common, path.join("logs", "refs", "heads", ...branch.split("/")), LOG_BYTES)?.bytes?.toString("utf8").includes(commit));
  }

  /** Makes a branch, and only where there is none: `git branch` would do so as well, but could not say afterwards whose it is. */
  async begin(common, { title, wish, commit, id, on }) {
    let branch = wish;
    for (let tried = 0; ; tried += 1) {
      branch ||= this.free(common, title);
      on({ branch, made: false });
      try {
        await this.git(common, ["update-ref", "--create-reflog", "-m", Trees.mark(id), `refs/heads/${branch}`, commit, "0".repeat(commit.length)]);
        on({ branch, made: true });
        return branch;
      } catch (error) {
        const next = this.free(common, title);
        // Somebody was faster, or the wished one is in another's way by now.
        if (tried > 20 || (next === branch && !wish) || !error.exit) throw error;
        branch = next;
        wish = "";
      }
    }
  }

  /** Whether a branch is checked out anywhere. */
  busy(common, branch) {
    const heads = [path.join(common, "HEAD")];
    try {
      for (const name of fs.readdirSync(path.join(common, "worktrees"))) heads.push(path.join(common, "worktrees", name, "HEAD"));
    } catch { /* it has none */ }
    return heads.some((file) => BRANCH.exec(said(file))?.[1] === branch);
  }

  /**
   * Writes the project as `commit` has it into `folder`, an empty one of this
   * program's. `resume`: `{branch, commit, made, by}` of a worktree that went, to
   * go on with; `by` is whose the branch was. `on(tree)` hears of the branch before it is made, and again
   * once it is. Resolves to `{branch, commit, common, git, base, made, start, by}`:
   * `base` is the commit it began with, or "" where it goes on with others,
   * `start` that commit in any case, and `made` says that the branch is this
   * program's. Only such a one is ever moved or deleted. `id`: of the copy.
   */
  add({ common, commit: head }, folder, { title, id = "", resume = null, on = () => {}, over = () => false }) {
    return this.alone(common, async () => {
      const names = new Names({ git: common, common });
      const wish = resume?.branch && BRANCH.test(`ref: refs/heads/${resume.branch}`) ? resume.branch : "";
      const yes = [() => true, () => false], stood = resume?.commit && await this.git(common, ["cat-file", "-e", `${resume.commit}^{commit}`]).then(...yes) ? resume.commit : "";
      let tip = wish && names.commit(`refs/heads/${wish}`);
      const made = this.log(common, wish), other = Boolean(tip && resume.by && made.first) && this.whose(common, wish) !== resume.by;
      const taken = other || Boolean(tip && stood && tip !== stood) && !await this.git(common, ["merge-base", "--is-ancestor", stood, tip]).then(...yes) && !this.logged(common, wish, stood);
      // Only the name is the same: somebody deleted the branch and made another one. What stood there gets one of its own.
      if (taken) tip = "";
      const last = tip || stood;
      // Where the project has all of it by now, the chat goes on from there.
      const caught = Boolean(last) && await this.git(common, ["merge-base", "--is-ancestor", last, head]).then(...yes);
      const there = Boolean(tip) && !this.busy(common, wish), ours = there && resume.made === true && this.created(common, wish, ""), again = there && (!caught || ours);
      const commit = caught || !last ? head : last;
      // What is there may name another project within this one, whatever the project says right now.
      if (parts(await this.git(common, ["ls-tree", "-r", "-z", commit])).some((line) => line.startsWith("160000 "))) throw problem("worktree");
      let tree = { ...(resume?.commit && !stood ? { lost: true } : {}), commit, common, base: commit === head ? head : "", start: commit === head ? head : resume?.start || "", ...(again ? { keep: true } : {}) };
      const told = (more) => { tree = { ...tree, ...more }; on(tree); };
      let branch = wish;
      if (again) {
        told({ branch, made: ours });
        if (caught && tip !== head) await this.git(common, ["update-ref", "-m", "consens: the project has it", `refs/heads/${branch}`, head, tip]);
      } else branch = await this.begin(common, { title, wish: wish && resume.made && !tip && !taken ? wish : "", commit, id, on: told });
      let child, waits;
      try {
        // Its end is waited for whatever happens: Git and what it started must not write on while the folder is cleared away.
        const work = this.git(common, ["worktree", "add", "--quiet", "--", folder, branch], { patience: 0, begun: (one) => { child = one; } });
        const until = Date.now() + PATIENCE;
        waits = setInterval(() => {
          if (!over() && Date.now() <= until) return;
          clearInterval(waits);
          endTree(child.pid);
        }, 250);
        await work;
      } catch (error) {
        throw over() ? problem("cancelled") : error;
      } finally {
        clearInterval(waits);
      }
      const found = gitOf(folder, this.repository.home), now = found && new Names(found).head;
      if (found?.root !== folder || found.common !== common || now.branch !== branch || now.commit !== commit) throw problem("worktree");
      return { ...tree, git: found.git, by: this.whose(common, branch) };
    });
  }

  /** Whether Git was cut off while it made this worktree: until it is done it keeps it locked, and says so. Any other lock is somebody's word that it must stay. */
  halfway(common, place) {
    const dir = path.join(common, "worktrees"), name = fs.readdirSync(dir).find((one) => path.dirname(path.resolve(dir, one, said(path.join(dir, one, "gitdir")) || ".")) === place);
    return Boolean(name) && said(path.join(dir, name, "locked")) === "initializing";
  }

  /** Whether what Git wrote down of a worktree that is missing in `folder` holds something of its own: a lock somebody put there, a rebase that is not over, or a version that was only staged. The folder can have been moved, and then it goes on with that. */
  async holds({ git, common }, folder) {
    if (!fs.existsSync(git)) return false;
    if (fs.existsSync(path.join(git, "locked"))) return said(path.join(git, "locked")) !== "initializing";
    // It only has another name now, and `git worktree repair` finds it again as long as this is here.
    const beside = path.dirname(folder), real = (place) => { try { return fs.realpathSync.native(place); } catch { return ""; } };
    if (pending(git) || (fs.existsSync(beside) && fs.readdirSync(beside).some((name) => { const [, to] = /^gitdir: (.+)$/.exec(said(path.join(beside, name, ".git"))) || []; return to && real(path.resolve(beside, name, to)) === real(git); }))) return true;
    if (!fs.existsSync(path.join(git, "index"))) return false;
    return this.git(common, [`--git-dir=${git}`, `--work-tree=${this.repository.tmp()}`, "diff-index", "--cached", "--quiet", "HEAD", "--"]).then(() => false, () => true);
  }

  /** Whether this commit is here. */
  async has(common, commit) { return COMMIT.test(commit || "") && this.git(common, ["cat-file", "-e", `${commit}^{commit}`]).then(() => true, () => false); }

  /** What Git has written down of the worktree in `folder`, also once the folder is gone: the place as Git calls it, or "". */
  known(common, folder) {
    const dir = path.join(common, "worktrees");
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* it has none */ }
    // The folder itself may be gone. Windows has two names for those above it.
    const real = (place) => { try { return path.join(fs.realpathSync.native(path.dirname(place)), path.basename(place)); } catch { return place; } };
    return names.map((name) => said(path.join(dir, name, "gitdir")) && path.dirname(path.resolve(dir, name, said(path.join(dir, name, "gitdir")))))
      .find((place) => place && (place === folder || real(place) === real(folder))) || "";
  }

  /**
   * After its folder went: the repository forgets the worktree, and a branch
   * of this program as well where nothing ever happened on it. One with work
   * on it stays, also once that is merged, as in T3 Code: its name can be all
   * somebody knows it by. `keep` for one the chat goes on with. Never `prune`,
   * which would also forget one whose drive is not connected right now, and
   * nothing that is there again by now: Git itself refuses that.
   */
  forget({ common, branch, base, made, keep }, folder, id = "") {
    return this.alone(common, async () => {
      if (fs.existsSync(folder)) throw problem("worktree");
      const place = this.known(common, folder);
      if (place) await this.git(common, ["-c", "status.showUntrackedFiles=refuse", "worktree", "remove", ...(this.halfway(common, place) ? ["--force", "--force"] : []), "--", place]);
      const unused = () => !this.busy(common, branch) && this.created(common, branch, made ? "" : id) && this.log(common, branch).only;
      if (keep || !branch || !unused()) return;
      try {
        const tip = new Names({ git: common, common }).commit(`refs/heads/${branch}`);
        if (!tip) return;
        // With nothing of its own on it, what the server is known to have is enough.
        const others = (await this.git(common, ["for-each-ref", "--format=%(refname)", `--contains=${tip}`, "refs/heads", "refs/tags", ...(tip === base ? ["refs/remotes"] : [])])).split("\n").filter((ref) => ref && ref !== `refs/heads/${branch}`);
        // Meanwhile somebody can have checked it out, or made another one of that name.
        if (!others.length || !unused()) return;
        // Only as it was just now: somebody can commit there in this very moment.
        await this.git(common, ["update-ref", "-d", `refs/heads/${branch}`, tip]);
        await this.git(common, ["config", "--remove-section", `branch.${branch}`]).catch(() => {});
      } catch (error) {
        this.repository.log(`git: ${error.exit ?? error.code ?? error.name}`);
      }
    });
  }

  /** Those of these commits that no name leads to. */
  async loose(common, commits) {
    if (!commits || commits.length > MOST_LOOSE) throw problem("worktree");
    if (!commits.length) return [];
    const listed = await this.git(common, ["rev-list", "--no-walk=unsorted", ...commits, "--not", "--branches", "--tags", "--remotes"]);
    return listed.split("\n").filter(Boolean);
  }

  /**
   * How the worktree stands, or null where something in it is nowhere else and
   * no file shows it: a version only staged, a merge that is not over, a commit
   * no branch has. `committed(name, gone)` says of a file whether the
   * repository has it just like this. `compared(name)`: whether files are
   * looked at there at all. Without `edits` only commits count. With `pins`
   * commits no branch has are named instead: `{loose}`.
   */
  async state(folder, { git, common, branch: first }, { compared = () => true, changed = new Set(), edits = true, pins = false } = {}) {
    const { repository } = this;
    const found = gitOf(folder, repository.home);
    if (found?.root !== folder || found.git !== git || found.common !== common || pending(git)) return null;
    // Somebody told Git that it must not go.
    if (fs.existsSync(path.join(git, "locked"))) return null;
    const { head } = new Names(found);
    if (!head.commit) return null;
    const read = await repository.inside(folder, async (ask) => {
      const listed = parts(await ask("ls-files", "-v", "--stage", "-z"));
      await recheck(ask, changed, listed);
      const open = parts(await ask("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=dirty"));
      if (listed.some((line) => line.startsWith("160000", 2))) return null;
      if (edits && open.some((line) => /^[^ ?][^ ?]/.test(line) || (!compared(line.slice(3)) && !filled(line)))) return null;
      // Only these are compared by Git: the others somebody told it to overlook.
      const kept = new Set(listed.filter((line) => line.startsWith("H ")).map((line) => line.slice(line.indexOf("\t") + 1).normalize("NFC")));
      return { kept, told: new Set(listed.map((line) => line.slice(line.indexOf("\t") + 1).normalize("NFC"))), open: new Set(open.map((line) => line.slice(3).normalize("NFC"))), uncommitted: [...new Set(open.filter((line) => !filled(line) && path.posix.basename(line.slice(3)) !== ".DS_Store").map((line) => line.slice(3)))] };
    });
    if (!read) return null;
    const made = madeIn(git, "HEAD"), loose = await this.loose(common, made && [...new Set([...made, head.commit])]);
    if (loose.length) {
      // What was taken back on a branch, its own log still has.
      const logged = new Set([first, head.branch].filter(Boolean).flatMap((branch) => madeIn(common, `refs/heads/${branch}`) || []));
      const only = loose.filter((commit) => commit === head.commit || !logged.has(commit));
      if (only.length) return pins ? { loose: only } : null;
    }
    const after = new Names(found).head;
    if (pending(git) || after.commit !== head.commit || after.branch !== head.branch) return null;
    return { ...head, open: read.uncommitted, committed: (name, gone) => {
      const one = name.normalize("NFC");
      return !read.open.has(one) && (gone ? !read.told.has(one) : read.kept.has(one));
    } };
  }

  /** The commit and the branch a project is on, or null. */
  place(project) {
    const found = gitOf(project, this.repository.home);
    return found && new Names(found).head;
  }

  /** The folder of a worktree is gone, and commits may be known only to what Git wrote down of it. */
  async rescue({ git, common, branch }) {
    if (!fs.existsSync(git)) return;
    const { commit } = new Names({ git, common }).head, made = madeIn(git, "HEAD");
    const loose = await this.loose(common, [...new Set([...made || [], commit].filter(Boolean))]);
    if (loose.length) await this.pin(common, loose, branch);
  }

  /** Gives commits that no branch has one of their own. Resolves to its name, the first of several. */
  pin(common, commits, branch) {
    return this.alone(common, async () => {
      const tips = (await this.git(common, ["merge-base", "--independent", ...commits])).split("\n").filter(Boolean), names = [];
      for (const tip of tips) {
        const name = this.free(common, `${branch.replace(/^consens[/-]/, "")} kept`);
        await this.git(common, ["branch", "--no-track", "--", name, tip]);
        names.push(name);
      }
      return names[0] || "";
    });
  }

  /**
   * What the project has beside this commit it once stood at, or null where
   * Git does not say: `open`, the files with changes nobody has committed,
   * `since`, those another commit has differently by now, be it a later or an
   * earlier one, and `nested`, whether a repository lies in it.
   */
  apart(project, commit) {
    return this.repository.inside(project, async (ask, { commit: head }) => {
      const open = parts(await ask("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=dirty")).map((line) => line.slice(3));
      const since = head && head !== commit ? parts(await ask("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", commit, head, "--")) : [];
      return { open: open.filter((name) => !name.endsWith("/")), since, nested: open.some((name) => name.endsWith("/")) };
    }).catch(() => null);
  }

  /** The files of a worktree with changes nobody has committed, as `git status` says it: `[["??", name], …]`. What an install fills does not count. */
  async changes(folder) {
    const listed = parts(await this.repository.inside(folder, (ask) => ask("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=dirty")) || "");
    return listed.filter((line) => !filled(line)).map((line) => [line.slice(0, 2), line.slice(3)]);
  }

  /** The names of those. */
  async open(folder) { return [...new Set((await this.changes(folder)).map(([, name]) => name))]; }

  /** What these changes are right now, in one word: a yes to them is no yes to others. */
  stamp(folder, changes) {
    const hash = createHash("sha256");
    for (const [how, name] of changes) {
      const file = path.join(folder, ...name.split("/")), stat = statAt(file);
      const what = !stat ? "" : stat.isSymbolicLink() ? fs.readlinkSync(file) : stat.isFile() && stat.size <= STAMPED_BYTES ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
      hash.update(JSON.stringify([how, name, stat ? stat.mode : 0, what]));
    }
    return hash.digest("hex");
  }

  /**
   * Git in a folder of files, to write there. Null where the repository names a
   * program for that. `checks`: it has hooks of its own for a commit. They are
   * never run from here, outside of what holds the AI: it could have written them.
   */
  async writer(folder) {
    const found = gitOf(folder, this.repository.home);
    if (found?.root !== folder || !selfContained(found.common)) return null;
    for (const file of new Set([path.join(found.common, "config"), path.join(found.common, "config.worktree"), path.join(found.git, "config.worktree")])) {
      if (!fs.existsSync(file)) continue;
      const cwd = this.repository.tmp(), listed = parts(await output(this.repository.program, ["config", "--file", file, "--includes", "--null", "--name-only", "--list"], { cwd, env: { ...childEnv(), GIT_DIR: cwd } }));
      if (!await this.plain(file) || listed.some((key) => WRITES.test(key))) return null;
    }
    const { reaches } = await this.servers(found.common), [, dir] = (await this.said(found.common, "core\\.hookspath")).at(-1) || [];
    const env = { GIT_DIR: found.git, GIT_WORK_TREE: folder, GIT_EDITOR: "true", ...await this.unhooked(found.common) };
    const silent = reaches ? [] : ["-c", "core.sshCommand=false", "-c", "core.askPass=", "-c", "credential.helper="];
    const within = (more) => ({ cwd: folder, env: { ...childEnv(), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...env, ...more }, patience: WRITE_PATIENCE });
    const at = (more) => (...args) => output(this.repository.program, [...QUIET, ...CLOSELY, ...silent, ...args], within(more));
    const hooks = dir ? path.resolve(folder, dir.replace(/^~(?=\/)/, os.homedir())) : path.join(found.common, "hooks");
    const checks = Boolean(env.GIT_CONFIG_COUNT) || HOOKS.some((name) => { try { fs.accessSync(path.join(hooks, name), fs.constants.X_OK); return true; } catch { return false; } });
    return { ...found, checks, ask: at({}), at, within, silent };
  }

  /**
   * Holds the index of a folder as Git itself does while it writes there, so
   * that nobody can switch the branch or commit meanwhile. `work(ask)` has a
   * copy of it to write to, which takes its place once that is over, and only
   * then: whatever goes wrong before, it is as it was.
   */
  async holding(to, work) {
    const index = path.join(to.git, "index"), lock = `${index}.lock`;
    try {
      fs.copyFileSync(index, lock, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      throw error.code === "EEXIST" ? problem("merge_pending") : error;
    }
    try {
      // Git looks into a file once more that is not older than its index.
      const { atime, mtime } = fs.statSync(index);
      fs.utimesSync(lock, atime, mtime);
      const done = await work(to.at({ GIT_INDEX_FILE: lock }));
      fs.renameSync(lock, index);
      return done;
    } finally {
      // Git's own lock beside it stays where it was ended for taking too long.
      for (const file of [lock, `${lock}.lock`]) fs.rmSync(file, { force: true });
    }
  }

  /** Moves a branch once `work` is done, and takes hold of it before that: one that cannot be moved is known before anything was written. */
  async moving(to, { branch, from, commit, why }, work) {
    const child = spawn(this.repository.program, [...QUIET, ...to.silent, "update-ref", "-m", why, "--stdin"], { ...to.within({}), patience: undefined, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let heard = "", wrong = "", ended = false;
    const waits = [], look = () => { for (const wait of [...waits]) wait(); };
    child.stdout.on("data", (part) => { heard += part; look(); });
    child.stderr.on("data", (part) => { wrong = (wrong + part).slice(-400); });
    child.stdin.on("error", () => {});
    child.on("error", () => { ended = true; look(); });
    child.on("close", () => { ended = true; look(); });
    const timer = setTimeout(() => child.kill("SIGKILL"), 2 * WRITE_PATIENCE);
    const until = (word) => new Promise((resolve, reject) => {
      const wait = () => {
        if (!heard.includes(`${word}: ok`) && !ended) return;
        waits.splice(waits.indexOf(wait), 1);
        if (heard.includes(`${word}: ok`)) resolve(); else reject(Object.assign(problem("merge_unable"), { said: wrong }));
      };
      waits.push(wait);
      wait();
    });
    try {
      child.stdin.write(`start\nupdate refs/heads/${branch} ${commit} ${from}\nprepare\n`);
      await until("prepare");
      await work();
      child.stdin.write("commit\n");
      await until("commit");
    } finally {
      clearTimeout(timer);
      child.stdin.end();
      if (!ended) await new Promise((resolve) => { waits.push(() => { if (ended) resolve(); }); look(); });
    }
  }

  /** `-S` where the person signs what they commit. */
  async signs(ask) { return (await ask("config", "--type=bool", "--get", "commit.gpgsign").catch(() => "")).trim() === "true" ? ["-S"] : []; }

  /** Commits everything open in a worktree on the branch it is on. `seen` and `at` are what the person said yes to: the changes (`stamp`) and the commit below them, `on` the branch. Resolves to the new commit, or to that one where the files are just as it has them. */
  async commit(folder, message, { seen = "", at = "", on = "" } = {}) {
    const to = await this.writer(folder);
    if (!to) throw problem("merge_unable");
    return this.alone(to.common, async () => {
      if (pending(to.git)) throw problem("merge_pending");
      const { commit, branch } = new Names(to).head;
      if (!commit || !branch) throw problem("merge_unable");
      if ((at && at !== commit) || (on && on !== branch)) throw problem("merge_moved");
      const paths = path.join(this.repository.tmp(), `paths-${process.pid}-${Date.now()}`);
      let next = commit;
      await this.holding(to, async (ask) => {
        const open = await this.changes(folder), stands = this.stamp(folder, open);
        if (seen && stands !== seen) throw problem("merge_moved");
        if (!open.length) return;
        // As a commit it would only be a name for a repository that lies here.
        if (open.some(([how, name]) => name.endsWith("/") || UNMERGED.test(how))) throw problem("merge_unable");
        if (to.checks) throw problem("merge_checks");
        const lies = (name) => statAt(path.join(folder, ...name.split("/"))), given = async (names, ...args) => {
          if (!names.length) return;
          try {
            fs.writeFileSync(paths, names.map((name) => `${name}\0`).join(""), { mode: 0o600, flag: "wx" });
            await ask("--literal-pathspecs", ...args, `--pathspec-from-file=${paths}`, "--pathspec-file-nul");
          } finally {
            fs.rmSync(paths, { force: true });
          }
        };
        await recheck(ask, new Set(open.filter(([how]) => how[0] !== " " && how !== "??").map(([, name]) => name)));
        // Where a folder took the place of a file, `add` would take all that lies in it. What is gone in the index already neither of the two would find.
        const gone = open.filter(([how, name]) => how[1] !== " " && how !== "??" && (!lies(name) || lies(name).isDirectory())).map(([, name]) => name);
        await given([...new Set(gone)], "rm", "--cached", "--force", "--quiet");
        // Git looks into each of the files again, also where the index seems to have it like this.
        await given([...new Set(open.map(([, name]) => name))].filter((name) => lies(name) && !lies(name).isDirectory()), "add");
        // Somebody can have saved a file between that look and this one.
        if (this.stamp(folder, await this.changes(folder)) !== stands) throw problem("merge_moved");
        const tree = (await ask("write-tree")).trim();
        // Only what is staged differs. It would be gone with the index, and a commit without a change is none.
        if (tree === (await ask("rev-parse", `${commit}^{tree}`)).trim()) throw NOTHING_NEW;
        const made = (await ask("commit-tree", ...await this.signs(ask), "-p", commit, "-m", message, tree)).trim();
        const stood = new Names(to).head;
        if (stood.commit !== commit || stood.branch !== branch) throw problem("merge_moved");
        await ask("update-ref", "-m", `commit: ${message}`, `refs/heads/${branch}`, made, commit);
        next = made;
      }).catch((error) => { if (error !== NOTHING_NEW) throw error; });
      return next;
    });
  }

  /** Those of the files a merge would write that lie in the project already without Git knowing them, one it ignores for example. Git itself would replace those. */
  async covered(project, ask, names) {
    const fold = (name) => name.normalize("NFC").toLowerCase(), tracked = new Set(parts(await ask("ls-files", "-z")).map(fold)), found = new Set();
    for (const name of names) {
      const steps = name.split("/");
      for (let at = 1; at <= steps.length; at += 1) {
        const part = steps.slice(0, at).join("/"), stat = statAt(path.join(project, ...steps.slice(0, at)));
        if (!stat) break;
        if (stat.isDirectory()) {
          if (at < steps.length) continue;
          const inside = parts(await ask("--literal-pathspecs", "ls-files", "--others", "-z", "--", part));
          if (inside.length) found.add(inside[0]);
        } else {
          if (!tracked.has(fold(part))) found.add(part);
          break;
        }
      }
    }
    return [...found];
  }

  /** What the branch of a worktree would bring where the project is now: `{commits, tree}`, both null where Git cannot say. `same`: the project has all of it, after a squash for example. */
  async brings(common, commit, head) {
    const [count, tree, own] = await Promise.all([
      this.git(common, ["rev-list", "--count", commit, "--not", head]).then((text) => Number(text), () => null),
      this.git(common, ["merge-tree", "--write-tree", "--no-messages", head, commit]).then((text) => text.trim(), () => ""),
      this.git(common, ["rev-parse", `${head}^{tree}`]).then((text) => text.trim(), () => null),
    ]);
    return { commits: count, same: Boolean(tree) && tree === own };
  }

  /**
   * Brings `branch`, as it stands at `commit`, into the one a project is on, as
   * `git merge` does: nothing else is brought there, and nobody's open or
   * ignored file is touched. `into` and `head` say what the person was shown of
   * the project. Resolves to `{commit, files}`. Otherwise the project is as it
   * was, and the error says why: `merge_moved`, `merge_pending`,
   * `merge_conflict` or `merge_open`, both with `files`, or `merge_unable`
   * with Git's own words.
   *
   * `git merge` itself is not asked: it replaces ignored files, writes the
   * project before it knows that the branch can be moved, and goes into
   * whichever branch somebody switched to meanwhile.
   */
  async merge(project, { branch, commit, into, head }) {
    const to = await this.writer(project);
    if (!to) throw problem("merge_unable");
    return this.alone(to.common, async () => {
      const stands = () => { const names = new Names(to); return names.head.branch === into && names.head.commit === head && names.commit(`refs/heads/${branch}`) === commit; };
      if (!stands()) throw problem("merge_moved");
      if (pending(to.git)) throw problem("merge_pending");
      const is = (one, two) => to.ask("merge-base", "--is-ancestor", one, two).then(() => true, () => false);
      if (await is(commit, head)) return { commit: head, files: 0 };
      const straight = await is(head, commit);
      let next = commit;
      if (!straight) {
        const made = await to.ask("merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", head, commit).then((text) => ({ tree: text.split("\0")[0].trim() }), ({ exit, out = "", said }) => (exit === 1 ? { clash: out.split("\0").slice(1).filter(Boolean) } : { said }));
        if (made.clash) throw Object.assign(problem("merge_conflict"), { files: [...new Set(made.clash)].slice(0, MOST_NAMED) });
        if (!made.tree) throw Object.assign(problem("merge_unable"), { said: made.said });
        next = (await to.ask("commit-tree", ...await this.signs(to.ask), "-p", head, "-p", commit, "-m", `Merge branch '${branch}' into ${into}`, made.tree)).trim();
      }
      const files = parts(await to.ask("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", head, next, "--"));
      const refuse = (names) => { if (names.length) throw Object.assign(problem("merge_open"), { files: names.slice(0, MOST_NAMED) }); };
      await this.moving(to, { branch: into, from: head, commit: next, why: `merge ${branch}: ${straight ? "Fast-forward" : "Merge made by consens."}` }, () => this.holding(to, async (ask) => {
        if (!stands()) throw problem("merge_moved");
        const open = new Set(await this.open(project));
        refuse(files.filter((name) => open.has(name)));
        await recheck(ask, new Set(files));
        // One saved again without a change is no change. Git sees that only once it has looked into it.
        await ask("update-index", "-q", "--refresh").catch(() => {});
        if (process.platform === "win32") {
          const dirty = new Set(parts(await ask("diff-files", "--no-ext-diff", "--no-renames", "--name-only", "-z")));
          refuse(files.filter((name) => dirty.has(name)));
        }
        const news = parts(await ask("diff", "--no-ext-diff", "--no-renames", "--name-only", "--diff-filter=AT", "-z", head, next, "--"));
        refuse(await this.covered(project, ask, news));
        try {
          await ask("read-tree", "-m", "-u", head, next);
        } catch (error) {
          const declined = DECLINED.test(error.said || "");
          if (!declined) await this.unwritten(to, project, { head, next, files });
          throw Object.assign(problem(declined ? "merge_open" : "merge_unable"), { files: [], said: error.said });
        }
      }));
      return { commit: next, files: files.length };
    });
  }

  /**
   * A full disk stopped Git halfway. Only what stands there just as the merge
   * would have it was written by it and is taken back, and what is missing
   * comes again. Any other file is somebody's, saved meanwhile, and stays.
   */
  async unwritten(to, project, { head, next, files }) {
    const spare = path.join(this.repository.tmp(), `index-${process.pid}-${Date.now()}`), ask = to.at({ GIT_INDEX_FILE: spare });
    const between = async (kind) => new Set(parts(await ask("diff", "--no-ext-diff", "--no-renames", "--name-only", `--diff-filter=${kind}`, "-z", head, next, "--")));
    try {
      const news = await between("A"), gone = await between("D");
      await ask("read-tree", next);
      await ask("update-index", "-q", "--refresh").catch(() => {});
      const others = new Set(parts(await ask("diff-files", "--name-only", "-z")));
      // Of the one it was writing only the beginning is there. Whoever's that is, nothing is in it that the branch has not.
      for (const name of others) if (files.includes(name) && await this.begun(ask, `${next}:${name}`, path.join(project, ...name.split("/")))) others.delete(name);
      for (const name of files) if (!gone.has(name) && !others.has(name)) fs.rmSync(path.join(project, ...name.split("/")), { force: true });
      // The folders it made for them, where a file stood before for example.
      for (const name of news) {
        for (let steps = name.split("/").slice(0, -1); steps.length && !others.has(name); steps = steps.slice(0, -1)) try { fs.rmdirSync(path.join(project, ...steps)); } catch { break; }
      }
      await ask("read-tree", head);
      const missing = files.filter((name) => !news.has(name) && !statAt(path.join(project, ...name.split("/"))));
      for (let at = 0; at < missing.length; at += AT_ONCE) await ask("checkout-index", "-q", "--", ...missing.slice(at, at + AT_ONCE));
    } catch (error) {
      this.repository.log(`git: ${error.exit ?? error.code ?? error.name}`);
    } finally {
      fs.rmSync(spare, { force: true });
    }
  }

  /** Whether `file` is the beginning of what Git has as `blob`, whichever way its lines end. */
  async begun(ask, blob, file) {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    const plain = (text) => text.replaceAll("\r\n", "\n"), whole = plain(await ask("cat-file", "blob", blob).catch(() => ""));
    // Cut in the middle of a character or of a line's end.
    return whole.startsWith(plain(fs.readFileSync(file, "utf8")).replace(/(?:\uFFFD+|\r)$/, ""));
  }

  /** The commit and the branch it is on now, "" for none. */
  head({ git, common }) { return new Names({ git, common }).head; }

  /** The same where the folder is gone. Once Git forgot it as well, its branch still says where it stood. */
  last({ git, common, branch }) {
    const names = new Names({ git, common });
    let head = null;
    try { head = names.head; } catch { /* its place in the repository is gone */ }
    return head?.commit ? head : { branch, commit: names.commit(`refs/heads/${branch}`) };
  }

  /** That, and how many commits it has which neither the project, as it is checked out, nor the branch it began with has. */
  async own({ git, common, start, from }, project) {
    const names = new Names({ git, common }), { branch, commit } = names.head, there = gitOf(project, this.repository.home), head = there && new Names(there).head.commit;
    const known = [head, start, from?.ref && names.commit(from.ref)].filter(Boolean);
    const said = commit && known.length && !known.includes(commit) ? await this.git(common, ["rev-list", "--count", commit, "--not", ...known]).catch(() => "") : "";
    return { branch, commits: Number(said) || 0, ...(from?.name ? { into: from.name } : {}) };
  }
}
