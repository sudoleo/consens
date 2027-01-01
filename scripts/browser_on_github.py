"""Run chosen browser test files of a pushed commit on GitHub instead of in
the queue of this computer: `.\\dev.ps1 check browser -TestPath <files> -OnGitHub`.

The suite `browser-files` of .github/workflows/tests.yml runs them in one job.
GitHub names the run it started, so several at once are never mixed up, and the
result counts only if the run checked the very commit that is checked out here.

  python scripts/browser_on_github.py --files tests/e2e/test_a.py,tests/e2e/test_b.py
  python scripts/browser_on_github.py --files ... --no-wait   start it and leave
  python scripts/browser_on_github.py --run <id> [--no-wait]  its result later

Exit code: 0 green on this commit, 1 failed tests, 2 no result (not started,
still running, cancelled, another commit). 0 is never given for anything else.

The job itself calls `--accept` before its setup and `--result` after the tests.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = "tests.yml"
SUITE = "browser-files"
JOB = "browser-and-rules"
TEST_STEP = "Client rules, native transactions and Chromium"
# One job has 20 minutes, its tests run two at a time.
MAX_FILES = 20
# Each takes one of the places (20 on GitHub's smallest plan) that a push
# needs nine of for some four minutes.
MAX_RUNS = 4
FILE = re.compile(r"tests/e2e/test_[A-Za-z0-9_]+\.py")
POLL_SECONDS = 15
WAIT_MINUTES = 45


class Refused(Exception):
    """Why there is no result, in words for whoever called."""


def chosen(value: str, root: Path = ROOT) -> list[str]:
    """The files of a comma-separated list, or Refused. The job trusts nobody
    else with this: anyone who may start the workflow can type anything."""
    files = list(dict.fromkeys(part.strip() for part in value.split(",") if part.strip()))
    if not files:
        raise Refused("No browser test file chosen. Name files like tests/e2e/test_example.py, separated by commas.")
    for file in files:
        if not FILE.fullmatch(file):
            raise Refused(f"Not a browser test file: {file!r}. Only files like tests/e2e/test_example.py run there, no folders.")
        path = root / file
        if not path.is_file() or path.is_symlink():
            raise Refused(f"There is no {file} in this commit.")
    if len(files) > MAX_FILES:
        raise Refused(f"{len(files)} files are too many for one run, at most {MAX_FILES}. Split them, or run the whole suite: "
                      f"gh workflow run {WORKFLOW} --ref <branch> -f suite={JOB}")
    return files


# In the job

def escape(text: str) -> str:
    return text.replace("%", "%25").replace("\r", "").replace("\n", "%0A")


def result(files: list[str], report: Path) -> int:
    """Say what ran as an annotation, which can be read without a login, and
    fail a run that checked nothing."""
    try:
        cases = list(ET.parse(report).iter("testcase"))
    except (OSError, ET.ParseError):
        print("::error title=No result::The browser tests wrote no report: nothing is checked.")
        return 1
    count, ran = Counter(), set()
    for case in cases:
        kinds = {child.tag for child in case}
        kind = "failed" if kinds & {"failure", "error"} else "skipped" if "skipped" in kinds else "passed"
        count[kind] += 1
        if kind != "skipped":
            ran.update(file for file in files if case.get("classname", "").split(".")[:3] == file[:-3].split("/"))
    idle = [file for file in files if file not in ran]
    text = f"{count['passed']} passed, {count['failed']} failed, {count['skipped']} skipped"
    if idle:
        text += "\nNothing ran in: " + ", ".join(idle)
    print(f"::notice title=Browser tests::{escape(text)}")
    if not ran:
        print("::error title=Nothing checked::Every chosen test was skipped. These files do not run on GitHub.")
        return 1
    return 0


# On the computer of whoever calls

def output(*command: str) -> str:
    done = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if done.returncode:
        raise Refused(f"{' '.join(command[:3])} failed: {(done.stderr or done.stdout).strip()[:300]}")
    return done.stdout


def gh(path: str, **fields):
    """One call of the GitHub API with the login gh already has."""
    command = ["gh", "api", "--hostname", "github.com", path]
    if fields:
        command += ["--method", "POST", "--input", "-"]
    try:
        done = subprocess.run(command, input=json.dumps(fields) if fields else "", capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=60,
                              env={**os.environ, "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1"})
    except FileNotFoundError:
        raise Refused("The GitHub CLI (gh) is missing. Install it from https://cli.github.com and sign in once with: gh auth login") from None
    except subprocess.TimeoutExpired:
        raise Refused("GitHub did not answer within a minute.") from None
    if done.returncode:
        said = (done.stderr or done.stdout).strip()
        if done.returncode == 4 or "gh auth login" in said or "HTTP 401" in said:
            raise Refused("gh is not signed in to GitHub. Sign in once yourself with: gh auth login")
        raise Refused(f"GitHub refused: {said[:400]}")
    return json.loads(done.stdout) if done.stdout.strip() else {}


def repository() -> str:
    address = output("git", "remote", "get-url", "origin").strip()
    found = re.search(r"github\.com[:/]([\w.-]+/[\w.-]+?)(?:\.git)?/?$", address)
    if not found:
        raise Refused("origin is not a repository on github.com.")
    return found[1]


def pushed_branch(commit: str) -> str:
    """The branch on GitHub that ends at this commit: a run starts from a branch, not from a commit."""
    own = output("git", "rev-parse", "--abbrev-ref", "HEAD").strip()
    at = {}
    for line in output("git", "ls-remote", "--heads", "origin").splitlines():
        sha, name = line.split("\t", 1)
        at[name.removeprefix("refs/heads/")] = sha
    if at.get(own) == commit:
        return own
    for name, sha in at.items():
        if sha == commit:
            return name
    raise Refused(f"No branch on GitHub ends at the commit checked out here ({commit[:8]}). Push it first: git push -u origin HEAD")


def start(repo: str, files: list[str]) -> tuple[int, str]:
    changed = output("git", "status", "--porcelain").splitlines()
    if changed:
        raise Refused("GitHub only tests what is committed and pushed. Not committed here: "
                      + ", ".join(line[3:] for line in changed[:5]) + (f" and {len(changed) - 5} more" if len(changed) > 5 else ""))
    if SUITE not in (ROOT / ".github/workflows" / WORKFLOW).read_text(encoding="utf-8"):
        raise Refused("This branch does not know the way over GitHub yet. Merge origin/main into it first.")
    commit = output("git", "rev-parse", "HEAD").strip()
    branch = pushed_branch(commit)
    going = [run for status in ("queued", "in_progress")
             for run in gh(f"repos/{repo}/actions/workflows/{WORKFLOW}/runs?event=workflow_dispatch&status={status}&per_page=50")["workflow_runs"]
             if run["display_title"].startswith(TITLE)]
    if len(going) >= MAX_RUNS:
        raise Refused(f"{len(going)} such runs are going on GitHub already. More would hold up the checks of every push. "
                      "Try again in a few minutes, or wait in the queue of this computer: the same call without -OnGitHub.")
    begun = gh(f"repos/{repo}/actions/workflows/{WORKFLOW}/dispatches", ref=branch,
               inputs={"suite": SUITE, "files": ",".join(files)}, return_run_details=True)
    if not begun.get("workflow_run_id"):
        raise Refused("GitHub did not say which run it started. Look for it there: "
                      f"https://github.com/{repo}/actions/workflows/{WORKFLOW}")
    return begun["workflow_run_id"], commit


# run-name in tests.yml
TITLE = "Browser files: "


def seconds(begin: str | None, end: str | None) -> float:
    if not begin or not end:
        return 0
    # A checkout without a venv uses the system's Python; before 3.11 it reads no "Z".
    first, last = (datetime.fromisoformat(stamp.replace("Z", "+00:00")) for stamp in (begin, end))
    return max(0.0, (last - first).total_seconds())


def timing(run: dict, job: dict) -> str:
    step = next((step for step in job.get("steps", []) if step["name"] == TEST_STEP), {})
    tests = seconds(step.get("started_at"), step.get("completed_at"))
    around = seconds(job.get("started_at"), job.get("completed_at")) - tests
    return f"{seconds(run['created_at'], job.get('started_at')):.0f} s waiting for a machine, {around:.0f} s setup, {tests:.0f} s tests"


def report(repo: str, run: dict, commit: str) -> int:
    jobs = gh(f"repos/{repo}/actions/runs/{run['id']}/jobs?per_page=100")["jobs"]
    job = next((job for job in jobs if job["name"].startswith(JOB) and job["conclusion"] != "skipped"), None)
    notes = gh(f"repos/{repo}/check-runs/{job['id']}/annotations?per_page=100") if job else []
    numbers = next((note["message"] for note in notes if note.get("title") == "Browser tests"), "")
    for line in numbers.splitlines():
        print(f"[github] {line}")
    if job and job.get("started_at"):
        print(f"[github] {timing(run, job)}")
    if run["head_sha"] != commit:
        print(f"[github] NO RESULT: the run checked {run['head_sha']}, checked out here is {commit}.")
        return 2
    if run["conclusion"] == "success" and numbers:
        print(f"[github] GREEN for {commit}")
        return 0
    errors = [note for note in notes if note["annotation_level"] == "failure"
              and not note["message"].startswith(("Process completed with", "The operation was canceled"))]
    for note in errors:
        lines = note["message"].strip().splitlines()
        print(f"  - {note.get('title') or 'error'}: {lines[0][:300]}")
        for line in lines[1:10]:
            print(f"    {line[:300]}")
    if run["conclusion"] in ("failure", "timed_out") or errors:
        if not errors and job:
            failed = [step["name"] for step in job.get("steps", []) if step.get("conclusion") == "failure"]
            print(f"  - failed step: {', '.join(failed) or 'unknown'}")
        print(f"[github] RED for {commit}")
        return 1
    print(f"[github] NO RESULT: the run ended as {run['conclusion']}.")
    return 2


def follow(repo: str, number: int, commit: str, wait: bool) -> int:
    later = f"Its result later: dev.ps1 check browser -OnGitHub -Run {number}"
    deadline, said = time.monotonic() + WAIT_MINUTES * 60, ""
    while True:
        run = gh(f"repos/{repo}/actions/runs/{number}")
        if run["status"] == "completed":
            # Not sooner: a run has its title only some seconds after its start.
            if not run["display_title"].startswith(TITLE):
                raise Refused(f"Run {number} is not one of chosen browser files.")
            return report(repo, run, commit)
        if run["status"] != said:
            said = run["status"]
            print(f"[github] {said.replace('_', ' ')}", flush=True)
        if not wait:
            print(f"[github] NO RESULT yet. {later}")
            return 2
        if time.monotonic() >= deadline:
            print(f"[github] NO RESULT after {WAIT_MINUTES} minutes, the run goes on. {later}")
            return 2
        time.sleep(POLL_SECONDS)


def main(arguments: list[str] | None = None) -> int:
    sys.stdout.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--files", default="")
    parser.add_argument("--run", type=int)
    parser.add_argument("--no-wait", action="store_true")
    parser.add_argument("--accept", action="store_true", help="in the job: check BROWSER_FILES")
    parser.add_argument("--result", type=Path, help="in the job: the JUnit report of BROWSER_FILES")
    args = parser.parse_args(arguments)
    if args.accept or args.result:
        try:
            files = chosen(os.environ.get("BROWSER_FILES", ""))
        except Refused as refusal:
            print(f"::error title=Wrong choice of files::{escape(str(refusal))}")
            return 1
        if args.result:
            return result(files, args.result)
        # For `pytest $BROWSER_TESTS`: names of this pattern hold nothing a shell would act on.
        print("BROWSER_TESTS=" + " ".join(files))
        return 0
    try:
        repo = repository()
        if args.run:
            number, commit = args.run, output("git", "rev-parse", "HEAD").strip()
        else:
            number, commit = start(repo, chosen(args.files))
        print(f"[github] https://github.com/{repo}/actions/runs/{number}", flush=True)
        return follow(repo, number, commit, not args.no_wait)
    except Refused as refusal:
        print(f"[github] NO RESULT: {refusal}")
        return 2
    except (KeyError, TypeError, ValueError) as error:
        # Python's own exit code for it is 1, which means red here.
        print(f"[github] NO RESULT: GitHub answered in an unknown form ({type(error).__name__}: {error}).")
        return 2


if __name__ == "__main__":
    sys.exit(main())
