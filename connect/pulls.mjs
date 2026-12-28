/**
 * The pull request of a branch and how its checks went (docs/connect.md, "Stand
 * des Projekts"), from the person's own `gh`, GitHub's program for the command
 * line. It is signed in or it is not: nobody is asked for anything, and without
 * it there is simply no pull request to show. Only a confirmed job rerun writes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { childEnv } from "./policy.mjs";
import { locked, readJson, writeJson } from "./paths.mjs";
import { plainText, sumOf } from "./proof.mjs";
import { installed, output } from "./repository.mjs";
import { REMOVED, withoutSecrets } from "./secrets.mjs";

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
const FIELDS = "number,title,url,state,isDraft,baseRefName,mergeable,reviewDecision,statusCheckRollup,headRefOid,headRefName,isCrossRepository,headRepositoryOwner,headRepository,updatedAt";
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
const BAD = new Set(["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE"]);

function outcome(one) {
  if (one.status ? one.status !== "COMPLETED" : ["PENDING", "EXPECTED"].includes(one.state)) return "open";
  const result = one.conclusion || one.state;
  if (result === "ACTION_REQUIRED") return "approval";
  if (BAD.has(result)) return "failed";
  if (result === "CANCELLED") return "cancelled";
  return ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(result) ? "passed" : "unclear";
}

/** A run without a start time might be the latest. A tie is no reason to pick a job by list order. */
function latest(runs) {
  const last = runs.reduce((time, run) => Number.isFinite(run.at) ? Math.max(time, run.at) : time, -Infinity);
  const possible = runs.filter(run => !Number.isFinite(run.at) || run.at === last);
  // An ordinary pending check can time out for the fixer. A person's decision cannot.
  if (possible.some(run => run.result === "approval")) return { result: "approval" };
  if (possible.some(run => run.result === "open")) return { result: "open" };
  let chosen = possible[0];
  for (const run of possible) {
    if (run.result !== chosen.result) return { result: "unclear" };
    // Two failures agree on the verdict. Use a stable, nonempty log link if available.
    if (run.url && (!chosen.url || run.url < chosen.url)) chosen = run;
  }
  // A tie can establish failure, but cannot tell us which job to restart.
  return possible.length === 1 ? chosen : { ...chosen, job: undefined };
}

export function checksOf(rollup, identify) {
  const groups = new Map();
  for (const one of Array.isArray(rollup) ? rollup : []) {
    const name = one?.name || one?.context;
    const label = plainText(name, 120);
    if (!label) continue;
    const key = JSON.stringify([one.workflowName || "", name]);
    if (!groups.has(key)) groups.set(key, []);
    const time = one.startedAt || one.createdAt;
    // gh may encode a missing start as Go's zero time, even while the next run is queued.
    const at = typeof time === "string" && !time.startsWith("0001-01-01T") && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(time) ? Date.parse(time) : NaN;
    const result = outcome(one);
    const job = result === "failed" && one.__typename === "CheckRun" ? identify?.(one) : undefined;
    groups.get(key).push({ at, result, job, name: label, url: link(one.detailsUrl || one.targetUrl) });
  }
  const checks = { total: groups.size, open: 0, failed: 0, cancelled: 0, unclear: 0, names: [] };
  // The ten jobs we can show and use for logs must be the same if GitHub reorders the list.
  for (const key of [...groups.keys()].sort()) {
    const run = latest(groups.get(key));
    const { result } = run;
    if (result === "passed") continue;
    checks[result] = (checks[result] || 0) + 1;
    if (result === "failed" && checks.names.length < MOST_FAILED) checks.names.push({ name: run.name, url: run.url, ...(run.job ? { job: run.job } : {}) });
  }
  return checks;
}

// A slice through a pair of surrogates must not leave the second half in the output.
function tail(text, limit) {
  if (text.length <= limit) return text;
  const start = text.length - limit;
  return text.slice(/[\uDC00-\uDFFF]/.test(text[start]) ? start + 1 : start);
}

/** GitHub puts the job, the step and the time before every line. */
function endOf(log) {
  const part = tail(log, 8 * LOG_CHARS);
  const lines = stripVTControlCharacters(part).toWellFormed().replace(/[^\P{C}\n\t]/gu, "").split("\n").map((line) => line.replace(/^[^\t]*\t[^\t]*\t(?:\S+Z )?/, ""));
  const clean = withoutSecrets(lines.join("\n")).trim();
  const text = tail(clean, LOG_CHARS);
  if (!text.replaceAll(REMOVED, "").trim()) return { missing: "empty" };
  return { text, truncated: part.length < log.length || clean.length > LOG_CHARS };
}

// After a rename the configured remote can still use the old name. Only gh's own PR URL can supply the other one.
function pullRepository(at, pull) {
  if (!at || !URL.canParse(pull?.url)) return null;
  const { host, pathname, protocol, username, password } = new URL(pull.url);
  const match = /^\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/.exec(pathname);
  if (!match || match[2] !== String(pull.number) || protocol !== "https:" || username || password || host !== at.host.toLowerCase()) return null;
  return { host, name: match[1] };
}

function jobOf(at, url) {
  if (!at || !URL.canParse(url)) return null;
  const { host, pathname, protocol, username, password } = new URL(url);
  const match = /^\/([^/]+\/[^/]+)\/actions\/runs\/([1-9]\d*)\/job\/([1-9]\d*)\/?$/.exec(pathname);
  if (!match || protocol !== "https:" || username || password || host.toLowerCase() !== at.host.toLowerCase() || match[1].toLowerCase() !== at.name.toLowerCase()) return null;
  return { run: match[2], id: match[3] };
}

function missingLog(error) {
  if (error.exit === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "large";
  if (/\blogs?\b.*\bexpired\b|\bexpired logs?\b/i.test(error.said)) return "expired";
  if (/not found|\b404\b/i.test(error.said)) return "not_found";
  return "unavailable";
}

export class Pulls {
  /** `program`: the path of `gh`, "" for none; found by itself where nothing is given. */
  constructor({ tmp, file, program = null, fresh = FRESH, now = Date.now, account = signedIn }) {
    Object.assign(this, { tmp, file, program, fresh, now, signedIn: account, known: new Map(), choices: new Map() });
    if (file) {
      try {
        for (const [key, number] of Object.entries(readJson(file, {})).slice(-MOST_KEPT)) {
          if (/^[0-9a-f]{64}$/.test(key) && Number.isSafeInteger(number) && number > 0) this.choices.set(key, number);
        }
      } catch { /* A missing preference only means asking again. */ }
    }
  }

  remember(key, pull) {
    const id = sumOf(key);
    const number = pull?.state === "open" ? pull.number : undefined;
    if (this.choices.get(id) === number) return;
    this.choices.delete(id);
    if (number) this.choices.set(id, number);
    while (this.choices.size > MOST_KEPT) this.choices.delete(this.choices.keys().next().value);
    if (this.file) {
      try { writeJson(this.file, Object.fromEntries(this.choices)); }
      catch { /* The choice still holds for this session. */ }
    }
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

  freshness({ address, branch, source }) {
    const entry = this.known.get(this.key(address, branch, source));
    return { checkedAt: entry?.checkedAt ?? null, stale: Boolean(entry?.stale) };
  }

  /** The pull request of `branch`, or null for none and wherever nobody can tell. `source`: the fork the branch lies in, where that is another repository. */
  async of(address, branch, source = address, { soon = false, number, active, refresh = false } = {}) {
    const at = hosted(address);
    if (!this.asks(address) || !branch || branch.startsWith("-")) return null;
    const key = this.key(address, branch, source);
    const known = this.known.get(key);
    // A manual refresh skips the timer, but shares an in-flight lookup or choice.
    if (!number && known) {
      const matches = !active || known.choice === active;
      if (known.asking && (known.choosing || matches)) return known.asking;
      if (matches && !refresh && this.now() - known.at < (soon ? Math.min(SOON, this.fresh) : this.fresh)) return known.pull;
    }
    const entry = { pull: !active || known?.pull?.number === active ? known?.pull || null : null,
      checkedAt: known?.checkedAt, stale: known?.stale, choosing: Boolean(number),
      choice: number || active || this.choices.get(sumOf(key)) };
    this.known.delete(key);
    this.known.set(key, entry);
    while (this.known.size > MOST_KEPT) this.known.delete(this.known.keys().next().value);
    // A reply still in flight belongs to its own entry. It cannot change a later choice.
    const answer = this.ask(at, branch, hosted(source), entry.choice).then(pull => {
      if ((number && pull?.number !== number) || (active && pull?.number !== active)) {
        entry.stale = true;
        return number ? null : entry.pull;
      }
      if (this.known.get(key) === entry) this.remember(key, pull);
      entry.pull = pull;
      entry.checkedAt = this.now();
      entry.stale = false;
      return pull;
    }, error => {
      // gh exits with 4 for a missing login. Some versions just suggest the login command.
      const unsigned = error?.exit === 4 || /\bgh auth login\b/.test(error?.said || "");
      entry.stale = entry.checkedAt != null || !unsigned;
      return number ? null : entry.pull;
    }).finally(() => {
      entry.choosing = false;
      entry.choice = entry.pull?.number;
      entry.at = this.now();
      entry.asking = null;
    });
    // A concurrent refresh still sees the previous pull if an explicit selection fails.
    entry.asking = number ? answer.then(() => entry.pull) : answer;
    return answer;
  }

  /** A repair is bound to one PR. Its fresh check must never pick the comparison shown in the project panel. */
  async sure(address, branch, source = address, number) {
    if (!this.asks(address) || !branch || branch.startsWith("-")) throw Object.assign(new Error("gh"), { code: "gh" });
    return this.ask(hosted(address), branch, hosted(source), number, true);
  }

  // The job ID changes on a rerun. Keep the reservation even if the reply is lost.
  reserveJob(at, id) {
    const file = path.join(path.dirname(this.file), "job_reruns.json");
    const key = sumOf(`${at.host}/${at.name}/${id}`.toLowerCase());
    return locked(file, held => {
      const used = readJson(file, []);
      if (!Array.isArray(used) || !used.every(item => typeof item === "string" && /^[0-9a-f]{64}$/.test(item))) throw Object.assign(new Error("damaged"), { code: "damaged" });
      if (used.includes(key)) return false;
      writeJson(file, [...used, key], held);
      return true;
    });
  }

  /** The browser sends the fingerprint from the selected PR, never an API path or a command. */
  async job(from, { number, job, rerun }, still) {
    const { address, branch, source } = from, at = hosted(address);
    const match = pull => pull?.number === number && pull.state === "open" && (!rerun || !pull.checks.approval)
      && pull.checks.names.find(item => item.job === job);
    const selected = () => {
      const entry = this.known.get(this.key(address, branch, source));
      return entry && !entry.stale && !entry.choosing && match(entry.pull);
    };
    if (!selected()) return null;
    const fresh = () => this.sure(address, branch, source, number);
    const pull = await fresh();
    const check = match(pull);
    const native = check && jobOf(at, check.url);
    if (!native || (rerun && rerun !== pull.head)) return null;
    const { id, run } = native;
    const api = (suffix, ...args) => this.gh(["api", "--hostname", at.host, `repos/${at.name}/actions/${suffix}`, ...args]);
    const [info, workflow] = await Promise.all([api("jobs/" + id).then(JSON.parse), api("runs/" + run).then(JSON.parse)]);
    if (String(info.id) !== id || String(info.run_id) !== run || String(workflow.id) !== run ||
        info.head_sha !== pull.head || workflow.head_sha !== pull.head || plainText(info.name, 120) !== check.name ||
        info.status !== "completed" || !BAD.has(String(info.conclusion).toUpperCase())) return null;
    if (workflow.pull_requests?.length && !workflow.pull_requests.some(pr => pr.number === number && pr.head?.sha === pull.head)) return null;
    if (workflow.head_branch !== branch) return null;
    if (!workflow.head_repository?.full_name || workflow.head_repository.full_name.toLowerCase() !== hosted(source || address)?.name.toLowerCase()) return null;
    const attempt = workflow.run_attempt;
    let ready = workflow.status === "completed" && Number.isSafeInteger(attempt) && attempt > 0;
    if (ready && info.run_attempt === undefined) {
      // Some GitHub versions identify the attempt only through its job list.
      const list = await api(`runs/${run}/attempts/${attempt}/jobs?per_page=100`).then(JSON.parse).catch(() => null);
      ready = Boolean(list?.jobs?.some(item => String(item.id) === id && item.head_sha === pull.head && String(item.run_id) === run));
    } else ready = ready && info.run_attempt === attempt;
    if (rerun && !ready) return null;
    let details;
    if (!rerun) {
      const [[log], files] = await Promise.all([this.logs(address, [check], pull, PATIENCE),
        api(`runs/${run}/artifacts?per_page=100`).then(JSON.parse).catch(() => null)]);
      const artifacts = Array.isArray(files?.artifacts) ? files.artifacts.slice(0, 100).flatMap(item => {
        if (!Number.isSafeInteger(item?.id) || item.id < 1 || String(item.workflow_run?.id) !== run || item.workflow_run.head_sha !== pull.head) return [];
        return [{ name: plainText(item.name, 180), ...(item.expired === false ? { url: `https://${at.host}/${at.name}/actions/runs/${run}/artifacts/${item.id}` } : {}) }];
      }) : [];
      details = { head: pull.head, log, artifacts, incomplete: files?.total_count !== artifacts.length, ready: ready && !pull.checks.approval };
    }
    const verified = await fresh();
    if (!match(verified) || !(await still()) || !selected()) return null;
    if (details && verified.checks.approval) details.ready = false;
    if (!rerun) return details;
    if (!this.reserveJob(at, id)) return { status: "already" };
    try {
      await api("jobs/" + id + "/rerun", "--method", "POST");
      return { status: "requested" };
    } catch (error) {
      // Never use stderr as proof that it is safe to send the same job twice.
      if (/\(HTTP (401|403)\)\s*$/m.test(error?.said)) return { status: "denied" };
      return { status: "unknown" };
    }
  }

  /** Keep a place for each job even when GitHub has no output for it. Never forward stderr. */
  async logs(address, checks, pull, patience = LOG_PATIENCE) {
    const at = hosted(address);
    const renamed = pullRepository(at, pull);
    let remaining = MOST_LOGS;
    return Promise.all(checks.map(async ({ name, url }) => {
      const job = jobOf(at, url) || jobOf(renamed, url);
      if (!job) return { name, missing: url ? "external" : "no_link" };
      if (!this.asks(address)) return { name, missing: "unavailable" };
      if (!remaining) return { name, missing: "limit" };
      remaining -= 1;
      try {
        const log = await this.gh(["run", "view", "-R", `${at.host}/${at.name}`, "--job", job.id, "--log-failed"], patience);
        return { name, ...endOf(log) };
      } catch (error) {
        return { name, missing: missingLog(error) };
      }
    }));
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

  async ask({ host, name }, branch, source, number, exact = false) {
    const repo = host + "/" + name;
    const list = async (state, limit) => JSON.parse(await this.gh(["pr", "list", "-R", repo, "--head", branch, "--state", state, "--limit", String(limit), "--json", FIELDS]));
    // A branch can have years of closed pulls, as well as forks with the same branch name.
    let found = await list("all", 10);
    if (found.length === 10) {
      const open = await list("open", 100);
      if (open.length >= 100 && !number) throw new Error("Too many matching pull requests");
      found = [...open, ...found.filter(one => one.state !== "OPEN")];
      if (number && !found.some(one => one.number === number)) {
        const bound = JSON.parse(await this.gh(["pr", "view", String(number), "-R", repo, "--json", FIELDS]));
        if (bound?.headRefName === branch && bound.number === number) found.push(bound);
      }
    }
    const owner = source && source.name !== name ? source.name.split("/")[0].toLowerCase() : "";
    const own = found.filter(one => one && (!one.headRefName || one.headRefName === branch) &&
      (one.isCrossRepository !== true ? !owner : owner && owner === one.headRepositoryOwner?.login?.toLowerCase()
        && (!one.headRepository?.name || one.headRepository.name.toLowerCase() === source.name.split("/")[1].toLowerCase())));
    const open = own.filter(one => one.state === "OPEN").sort((a, b) => a.number - b.number);
    const choices = open.length > 1 ? open.map(one => ({ number: one.number, into: plainText(one.baseRefName, 200) })) : undefined;
    const pull = exact ? own.find(one => one.number === number)
      : choices ? open.find(one => one.number === number)
        : open[0] || own.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || b.number - a.number)[0];
    if (!exact && choices && !pull) return { choices };
    if (!pull || !Number.isSafeInteger(pull.number) || !link(pull.url)) return null;
    const review = { APPROVED: "approved", CHANGES_REQUESTED: "changes" }[pull.reviewDecision];
    const identify = one => {
      if (pullRepository({ host, name }, pull)?.name.toLowerCase() !== name.toLowerCase()) return;
      if (!/^[0-9a-f]{40}$/.test(pull.headRefOid) || pull.headRefName !== branch || !jobOf({ host, name }, one.detailsUrl)) return;
      return sumOf(JSON.stringify([repo, source, branch, this.signedIn(), pull.number, pull.baseRefName, pull.headRefOid, one.name, one.detailsUrl]));
    };
    return {
      ...(choices ? { choices } : {}), ...(exact ? { head: String(pull.headRefOid || "") } : {}),
      number: pull.number, title: plainText(pull.title, 200), url: link(pull.url), state: { OPEN: "open", MERGED: "merged" }[pull.state] || "closed", into: plainText(pull.baseRefName, 200), commit: String(pull.headRefOid || "").slice(0, 12),
      ...(pull.isDraft === true ? { draft: true } : {}), ...(pull.mergeable === "CONFLICTING" ? { conflict: true } : {}), ...(review ? { review } : {}), checks: checksOf(pull.statusCheckRollup, identify),
    };
  }
}
