/**
 * The pull request of a branch and how its checks went (docs/connect.md, "Stand
 * des Projekts"), from the person's own `gh`, GitHub's program for the command
 * line. It is signed in or it is not: nobody is asked for anything, and without
 * it there is simply no pull request to show. Only ever read.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { childEnv } from "./policy.mjs";
import { plainText } from "./proof.mjs";
import { installed, output } from "./repository.mjs";
import { withoutSecrets } from "./secrets.mjs";

const FRESH = 15_000;
/** Sooner where somebody has a reason to look: an answer may just have opened it. */
const SOON = 1_000;
const PATIENCE = 12_000;
const MOST_KEPT = 100;
const MOST_FAILED = 10;
/** Of what failed checks said, the end tells why. */
const MOST_LOGS = 4;
const LOG_CHARS = 6000;
const LOG_PATIENCE = 30_000;
const FIELDS = "number,title,url,state,isDraft,baseRefName,mergeable,reviewDecision,statusCheckRollup,headRefOid,isCrossRepository,headRepositoryOwner,updatedAt";
const PASS = ["GH_CONFIG_DIR", "GH_HOST", "GH_TOKEN", "GITHUB_TOKEN", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"];

/** `{ host, name }` of a repository's address, or null where it is nothing `gh` could know. */
export function hosted(address) {
  const [, host, name] = /^(?:https?:\/\/(?:[^/@\s]+@)?|ssh:\/\/(?:[\w.-]+@)?|(?:[\w.-]+@)?(?=[\w.-]+:[^/\d]))([\w.-]+?)(?::\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(address) || [];
  if (!host || name.split("/").some((part) => /^\.*$/.test(part)) || name.startsWith("-") || ["gitlab.com", "bitbucket.org", "codeberg.org"].includes(host)) return null;
  return { host: host === "ssh.github.com" ? "github.com" : host, name };
}

/** Where `gh` notes who is signed in. Only when it changed is of interest: another account may not see what this one saw. */
const signedIn = (env = process.env) => {
  const dir = env.GH_CONFIG_DIR || (env.XDG_CONFIG_HOME ? path.join(env.XDG_CONFIG_HOME, "gh") : process.platform === "win32" && env.APPDATA ? path.join(env.APPDATA, "GitHub CLI") : path.join(os.homedir(), ".config", "gh"));
  return fs.statSync(path.join(dir, "hosts.yml"), { throwIfNoEntry: false })?.mtimeMs || 0;
};

const link = (value) => {
  try {
    const { protocol, href, username } = new URL(value);
    return protocol === "https:" && !username ? href.slice(0, 600) : "";
  } catch {
    return "";
  }
};
const BAD = new Set(["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED"]);

/** How the checks of a pull request stand. Those a newer run of the same check replaced do not count. */
export function checksOf(rollup) {
  const newest = new Map();
  for (const one of Array.isArray(rollup) ? rollup : []) {
    const name = plainText(one?.name || one?.context, 120);
    if (!name) continue;
    const key = `${one.workflowName || ""}\n${name}`;
    const known = newest.get(key);
    if (!known || String(one.startedAt || "") >= String(known.startedAt || "")) newest.set(key, one);
  }
  const all = [...newest.values()];
  const open = all.filter((one) => (one.status ? one.status !== "COMPLETED" : ["PENDING", "EXPECTED"].includes(one.state)));
  const failed = all.filter((one) => !open.includes(one) && BAD.has(one.conclusion || one.state));
  return { total: all.length, open: open.length, failed: failed.length, names: failed.slice(0, MOST_FAILED).map((one) => ({ name: plainText(one.name || one.context, 120), url: link(one.detailsUrl || one.targetUrl) })) };
}

/** `--log-failed` puts the job, the step and the time before every line. */
function endOf(log) {
  const lines = stripVTControlCharacters(log.slice(-8 * LOG_CHARS)).toWellFormed().replace(/[^\P{C}\n\t]/gu, "").split("\n").map((line) => line.replace(/^[^\t]*\t[^\t]*\t(?:\S+Z )?/, ""));
  return withoutSecrets(lines.join("\n")).trim().slice(-LOG_CHARS);
}

export class Pulls {
  /** `program`: the path of `gh`, "" for none; found by itself where nothing is given. */
  constructor({ tmp, program = null, fresh = FRESH, now = Date.now, account = signedIn }) {
    Object.assign(this, { tmp, program, fresh, now, signedIn: account, known: new Map() });
  }

  /** The branch an open pull request goes into, as far as it is known already: it may be another one than the main one. */
  into(address, branch, source) {
    const pull = this.kept(address, branch, source);
    return pull?.state === "open" ? pull.into : "";
  }

  /** Whether there is anybody to ask about this address. */
  asks(address) {
    if (this.program === null) this.program = installed("gh");
    return Boolean(this.program && hosted(address));
  }

  /** Two forks can have a branch of the same name. */
  key(address, branch, source = address) {
    const [at, from] = [hosted(address), hosted(source)];
    return at && [`${at.host}/${at.name}`, from ? `${from.host}/${from.name}` : "", branch, this.signedIn()].join("\n");
  }

  /** What the last answer was, without asking again. */
  kept(address, branch, source) {
    return this.known.get(this.key(address, branch, source))?.pull || null;
  }

  /** The pull request of `branch`, or null for none and wherever nobody can tell. `source`: the fork the branch lies in, where that is another repository. */
  async of(address, branch, source = address, { soon = false } = {}) {
    const at = hosted(address);
    if (!this.asks(address) || !branch || branch.startsWith("-")) return null;
    const key = this.key(address, branch, source);
    const known = this.known.get(key);
    if (known && (known.asking || this.now() - known.at < (soon ? Math.min(SOON, this.fresh) : this.fresh))) return known.asking || known.pull;
    const asking = this.ask(at, branch, hosted(source)).then((pull) => { this.known.set(key, { at: this.now(), pull }); return pull; }, () => { this.known.set(key, { at: this.now(), pull: known?.pull || null }); return known?.pull || null; });
    this.known.delete(key);
    this.known.set(key, { at: this.now(), pull: known?.pull || null, asking });
    while (this.known.size > MOST_KEPT) this.known.delete(this.known.keys().next().value);
    return asking;
  }

  /** The same, asked now. Rejects where nobody can tell, for whoever begins something on it. */
  async sure(address, branch, source = address) {
    const at = hosted(address);
    if (!this.asks(address) || !branch || branch.startsWith("-")) throw Object.assign(new Error("gh"), { code: "gh" });
    const key = this.key(address, branch, source);
    const pull = await this.ask(at, branch, hosted(source));
    this.known.set(key, { at: this.now(), pull });
    return pull;
  }

  /** What the failed jobs of GitHub Actions among `checks` said last, as `[{ name, text }]`. Of another service there is only the name. */
  async logs(address, checks) {
    const at = hosted(address);
    if (!this.asks(address)) return [];
    const jobs = checks.map(({ name, url }) => ({ name, job: /\/actions\/runs\/\d+\/job\/(\d+)/.exec(url)?.[1] })).filter(({ job }) => job).slice(0, MOST_LOGS);
    const said = await Promise.all(jobs.map(({ job }) => this.gh(["run", "view", "-R", `${at.host}/${at.name}`, "--job", job, "--log-failed"], LOG_PATIENCE).catch(() => "")));
    return jobs.map(({ name }, index) => ({ name, text: endOf(said[index]) })).filter(({ text }) => text);
  }

  /** Runs `gh` in an empty folder: in a repository it would go by what is set there. */
  async gh(args, patience = PATIENCE) {
    const cwd = fs.mkdtempSync(path.join(this.tmp(), "gh-"));
    try {
      const env = { ...childEnv(), ...Object.fromEntries(PASS.filter((one) => process.env[one]).map((one) => [one, process.env[one]])), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
      return await output(this.program, args, { cwd, env, patience });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  async ask({ host, name }, branch, source) {
    const found = JSON.parse(await this.gh(["pr", "list", "-R", `${host}/${name}`, "--head", branch, "--state", "all", "--limit", "10", "--json", FIELDS]));
    // The branch of a stranger's fork can have the same name.
    const owner = source && source.name !== name ? source.name.split("/")[0].toLowerCase() : "";
    const own = found.filter((one) => one && (one.isCrossRepository !== true ? !owner : owner === String(one.headRepositoryOwner?.login).toLowerCase()));
    const pull = own.find((one) => one.state === "OPEN") || own.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
    if (!pull || !Number.isSafeInteger(pull.number) || !link(pull.url)) return null;
    const review = { APPROVED: "approved", CHANGES_REQUESTED: "changes" }[pull.reviewDecision];
    return {
      number: pull.number, title: plainText(pull.title, 200), url: link(pull.url), state: { OPEN: "open", MERGED: "merged" }[pull.state] || "closed", into: plainText(pull.baseRefName, 200), commit: String(pull.headRefOid || "").slice(0, 12),
      ...(pull.isDraft === true ? { draft: true } : {}), ...(pull.mergeable === "CONFLICTING" ? { conflict: true } : {}), ...(review ? { review } : {}), checks: checksOf(pull.statusCheckRollup),
    };
  }
}
