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
import fs from "node:fs";
import path from "node:path";

import { BRANCH, gitOf } from "./folder.mjs";
import { childEnv } from "./policy.mjs";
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
const FOLDED = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

/** What a chat is about, as a part of a branch's name. */
export function slug(title) {
  const plain = String(title || "").normalize("NFC").toLowerCase().replace(/[äöüß]/g, (letter) => FOLDED[letter]).normalize("NFKD").replace(/\p{M}+/gu, "");
  return plain.replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "") || "chat";
}

const problem = (code) => Object.assign(new Error(code), { code });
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
  }

  /** The person's Git in the repository itself, with nothing of the repository's own running. */
  git(common, args, more = {}) {
    const env = { ...childEnv(), GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_LFS_SKIP_SMUDGE: "1", LC_ALL: "C" };
    // Git LFS takes what lies here and fetches nothing. Should it ask all the same, the repository names no program for that.
    const silent = ["-c", "core.sshCommand=false", "-c", "core.askPass=", "-c", "credential.helper="];
    return output(this.repository.program, [`--git-dir=${common}`, ...QUIET, ...silent, ...args], { cwd: common, env, ...more });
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
    return listed === null || parts(listed).some((line) => line.startsWith("160000 ")) ? null : { git: found.git, common: found.common, commit };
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

  /** A name no branch has yet. */
  free(common, title) {
    const names = new Names({ git: common, common });
    // Where a branch is called like the first part itself, none can lie below it.
    const start = `${OWN}${names.commit(`refs/heads/${OWN}`) ? "-" : "/"}${slug(title)}`;
    for (let at = 1; ; at += 1) {
      const name = at === 1 ? start : `${start}-${at}`;
      if (!names.commit(`refs/heads/${name}`) && !fs.existsSync(path.join(common, "refs", "heads", ...name.split("/")))) return name;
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
   * program's. `resume`: `{branch, commit, made}` of a worktree that went, to
   * go on with. `on(tree)` hears of the branch before it is made. Resolves to
   * `{branch, commit, common, git, base, made}`: `base` is the commit of the
   * project it began with, or "" where it goes on with others, and `made` says
   * that the branch is this program's. Only such a one is ever moved or deleted.
   */
  add({ common, commit: head }, folder, { title, resume = null, on = () => {}, over = () => false }) {
    return this.alone(common, async () => {
      const names = new Names({ git: common, common });
      const wish = resume?.branch && BRANCH.test(`ref: refs/heads/${resume.branch}`) ? resume.branch : "";
      const tip = wish && names.commit(`refs/heads/${wish}`), yes = [() => true, () => false];
      const last = tip || (resume && await this.git(common, ["cat-file", "-e", `${resume.commit}^{commit}`]).then(...yes) ? tip || resume.commit : "");
      // Where the project has all of it by now, the chat goes on from there.
      const caught = Boolean(last) && await this.git(common, ["merge-base", "--is-ancestor", last, head]).then(...yes);
      const there = Boolean(tip) && !this.busy(common, wish), again = there && (!caught || resume.made === true);
      const commit = caught || !last ? head : last;
      const branch = again || (wish && resume.made && !tip) ? wish : this.free(common, title);
      const tree = { branch, commit, common, base: commit === head ? head : "", made: again ? resume.made === true : true, ...(again ? { keep: true } : {}) };
      on(tree);
      const how = again && !caught ? ["--", folder, branch] : ["--no-track", again ? "-B" : "-b", branch, "--", folder, commit];
      let child, waits;
      try {
        // Its end is waited for whatever happens: Git and what it started must not write on while the folder is cleared away.
        const work = this.git(common, ["worktree", "add", "--quiet", ...how], { patience: 0, begun: (one) => { child = one; } });
        const until = Date.now() + PATIENCE;
        waits = setInterval(() => { if (over() || Date.now() > until) child.kill("SIGTERM"); }, 250);
        await work;
      } catch (error) {
        throw over() ? problem("cancelled") : error;
      } finally {
        clearInterval(waits);
      }
      const found = gitOf(folder, this.repository.home), now = found && new Names(found).head;
      if (found?.root !== folder || found.common !== common || now.branch !== branch || now.commit !== commit) throw problem("worktree");
      return { ...tree, git: found.git };
    });
  }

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
   * of this program as well where another one here has all that was committed
   * on it. `keep` for one the chat goes on with. That it was pushed is not
   * enough: over there it can be deleted. Never `prune`, which would also
   * forget one whose drive is not connected right now.
   */
  forget({ common, branch, base, made, keep }, folder) {
    return this.alone(common, async () => {
      if (fs.existsSync(folder)) throw problem("worktree");
      const place = this.known(common, folder);
      // Twice, for Git keeps one locked while it makes it, and a power cut leaves it so.
      if (place) await this.git(common, ["worktree", "remove", "--force", "--force", "--", place]);
      if (!made || keep || !branch) return;
      try {
        const tip = new Names({ git: common, common }).commit(`refs/heads/${branch}`);
        if (!tip || this.busy(common, branch)) return;
        const others = (await this.git(common, ["for-each-ref", "--format=%(refname)", `--contains=${tip}`, "refs/heads", "refs/tags"])).split("\n").filter((ref) => ref && ref !== `refs/heads/${branch}`);
        if ((!others.length && tip !== base) || (await this.loose(common, madeIn(common, `refs/heads/${branch}`))).length) return;
        await this.git(common, ["branch", "-D", "--quiet", "--", branch]);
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
  async state(folder, { git, common, branch: first }, { compared = () => true, edits = true, pins = false } = {}) {
    const { repository } = this;
    const found = gitOf(folder, repository.home);
    if (found?.root !== folder || found.git !== git || found.common !== common || pending(git)) return null;
    // Somebody told Git that it must not go.
    if (fs.existsSync(path.join(git, "locked"))) return null;
    const { head } = new Names(found);
    if (!head.commit) return null;
    const read = await repository.inside(folder, async (ask) => {
      const listed = parts(await ask("ls-files", "-v", "--stage", "-z")), open = parts(await ask("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=dirty"));
      if (listed.some((line) => line.startsWith("160000", 2))) return null;
      if (edits && open.some((line) => /^[^ ?][^ ?]/.test(line) || (!line.startsWith("??") && !compared(line.slice(3))))) return null;
      // Only these are compared by Git: the others somebody told it to overlook.
      const kept = new Set(listed.filter((line) => line.startsWith("H ")).map((line) => line.slice(line.indexOf("\t") + 1).normalize("NFC")));
      return { kept, told: new Set(listed.map((line) => line.slice(line.indexOf("\t") + 1).normalize("NFC"))), open: new Set(open.map((line) => line.slice(3).normalize("NFC"))) };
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
    return { ...head, committed: (name, gone) => {
      const one = name.normalize("NFC");
      return !read.open.has(one) && (gone ? !read.told.has(one) : read.kept.has(one));
    } };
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
   * How the project differs from this commit, or null where Git does not say:
   * `open`, the files with changes nobody has committed, `since`, those it has
   * committed since, and `nested`, whether a repository lies in it.
   */
  apart(project, commit) {
    return this.repository.inside(project, async (ask, { commit: head }) => {
      const open = parts(await ask("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=dirty")).map((line) => line.slice(3));
      const since = head && head !== commit ? parts(await ask("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", `${commit}...${head}`, "--")) : [];
      return { open: open.filter((name) => !name.endsWith("/")), since, nested: open.some((name) => name.endsWith("/")) };
    }).catch(() => null);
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

  /** That, and how many commits it has which the project, as it is checked out, does not. */
  async own({ git, common }, project) {
    const { branch, commit } = new Names({ git, common }).head, there = gitOf(project, this.repository.home), head = there && new Names(there).head.commit;
    const said = commit && head && commit !== head ? await this.git(common, ["rev-list", "--count", commit, "--not", head]).catch(() => "") : "";
    return { branch, commits: Number(said) || 0 };
  }
}
