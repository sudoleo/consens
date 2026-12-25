/**
 * The pull request of a branch and how its checks went (docs/connect.md, "Stand
 * des Projekts"), from the person's own `gh`, GitHub's program for the command
 * line. It is signed in or it is not: nobody is asked for anything, and without
 * it there is simply no pull request to show. Only ever read.
 */
import fs from "node:fs";
import path from "node:path";

import { childEnv } from "./policy.mjs";
import { plainText } from "./proof.mjs";
import { installed, output } from "./repository.mjs";

const FRESH = 15_000;
/** Sooner where somebody has a reason to look: an answer may just have opened it. */
const SOON = 1_000;
const PATIENCE = 12_000;
const MOST_KEPT = 100;
const MOST_FAILED = 10;
const FIELDS = "number,title,url,state,isDraft,baseRefName,mergeable,reviewDecision,statusCheckRollup,headRefOid,isCrossRepository,headRepositoryOwner,updatedAt";
const PASS = ["GH_CONFIG_DIR", "GH_HOST", "GH_TOKEN", "GITHUB_TOKEN", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"];

/** `{ host, name }` of a repository's address, or null where it is nothing `gh` could know. */
export function hosted(address) {
  const [, host, name] = /^(?:https?:\/\/(?:[^/@\s]+@)?|ssh:\/\/(?:[\w.-]+@)?|(?:[\w.-]+@)?(?=[\w.-]+:[^/\d]))([\w.-]+?)(?::\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(address) || [];
  if (!host || name.split("/").some((part) => /^\.*$/.test(part)) || name.startsWith("-") || ["gitlab.com", "bitbucket.org", "codeberg.org"].includes(host)) return null;
  return { host: host === "ssh.github.com" ? "github.com" : host, name };
}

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

export class Pulls {
  /** `program`: the path of `gh`, "" for none; found by itself where nothing is given. */
  constructor({ tmp, program = null, fresh = FRESH, now = Date.now }) {
    Object.assign(this, { tmp, program, fresh, now, known: new Map() });
  }

  /** The branch an open pull request goes into, as far as it is known already: it may be another one than the main one. */
  into(address, branch) {
    const pull = this.kept(address, branch);
    return pull?.state === "open" ? pull.into : "";
  }

  /** Whether there is anybody to ask about this address. */
  asks(address) {
    if (this.program === null) this.program = installed("gh");
    return Boolean(this.program && hosted(address));
  }

  /** What the last answer was, without asking again. */
  kept(address, branch) {
    const at = hosted(address);
    return (at && this.known.get(`${at.host}/${at.name}\n${branch}`)?.pull) || null;
  }

  /** The pull request of `branch`, or null for none and wherever nobody can tell. `source`: the fork the branch lies in, where that is another repository. */
  async of(address, branch, source = address, { soon = false } = {}) {
    const at = hosted(address);
    if (!this.asks(address) || !branch || branch.startsWith("-")) return null;
    const key = `${at.host}/${at.name}\n${branch}`;
    const known = this.known.get(key);
    if (known && (known.asking || this.now() - known.at < (soon ? Math.min(SOON, this.fresh) : this.fresh))) return known.asking || known.pull;
    const asking = this.ask(at, branch, hosted(source)).then((pull) => { this.known.set(key, { at: this.now(), pull }); return pull; }, () => { this.known.set(key, { at: this.now(), pull: known?.pull || null }); return known?.pull || null; });
    this.known.delete(key);
    this.known.set(key, { at: this.now(), pull: known?.pull || null, asking });
    while (this.known.size > MOST_KEPT) this.known.delete(this.known.keys().next().value);
    return asking;
  }

  async ask({ host, name }, branch, source) {
    const cwd = fs.mkdtempSync(path.join(this.tmp(), "gh-"));
    try {
      const env = { ...childEnv(), ...Object.fromEntries(PASS.filter((one) => process.env[one]).map((one) => [one, process.env[one]])), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
      const found = JSON.parse(await output(this.program, ["pr", "list", "-R", `${host}/${name}`, "--head", branch, "--state", "all", "--limit", "10", "--json", FIELDS], { cwd, env, patience: PATIENCE }));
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
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
