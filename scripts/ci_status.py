"""Read the CI result of main from GitHub.

Red runs are not read from the inbox: whoever pushes checks their own run,
and the daily CI watcher reads the last day. Failed tests come from the
annotations that scripts/ci_annotate_failures.py writes. The public API allows
60 requests per hour and IP. At that limit an existing gh login can continue
the report. An incomplete report keeps any confirmed failures (exit code 1).

  python scripts/ci_status.py              runs on main in the last 26 hours
  python scripts/ci_status.py --hours 72   a longer window
  python scripts/ci_status.py --wait       wait for the run of the local HEAD
  python scripts/ci_status.py --wait --sha <commit>

Exit code: 0 all green, 1 failed tests, 2 unknown (no run, timeout, API, or a
job that never got a machine: nothing failed, and nothing was checked).
"""
from __future__ import annotations

import argparse
import json
import os
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

REPO = "sudoleo/consens"
PUSH_WORKFLOW = "Regression tests"
# The second one never runs for a push, only nightly and on demand.
WORKFLOWS = (PUSH_WORKFLOW, "Computer app")
API = f"https://api.github.com/repos/{REPO}"
POLL_SECONDS = 60
PAGE_SIZE = 50
WAIT_MINUTES = 40
# Annotations GitHub adds to every failed or cancelled step; the test names
# say more.
NOISE = ("Process completed with exit code", "The operation was canceled.")
# A job over its time limit ends cancelled, like one a newer run or a person
# cancelled, but it failed: the nightly browser suite ran into it unseen.
TIMED_OUT = "exceeded the maximum execution time"
# GitHub had no machine for a job (the Macs of the iPhone tests): it ends
# cancelled too, in a run that counts as failed.
NO_RUNNER = "was not acquired by Runner"


class ApiError(Exception):
    pass


class RateLimit(ApiError):
    pass


def tls_context():
    """The system's roots plus certifi's. Windows only has the roots it has
    already fetched, and the issuer of api.github.com was not among them
    (2026-10-27): every --wait after a push ended unreachable."""
    context = ssl.create_default_context()
    try:
        import certifi
    except ImportError:
        return context
    context.load_verify_locations(certifi.where())
    return context


TLS = tls_context()


def get(path):
    request = urllib.request.Request(API + path, headers={
        "Accept": "application/vnd.github+json", "User-Agent": "consens-ci-status"})
    try:
        with urllib.request.urlopen(request, timeout=30, context=TLS) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        headers = exc.headers or {}
        if exc.code == 429 or (exc.code == 403 and (
                headers.get("X-RateLimit-Remaining") == "0" or headers.get("Retry-After"))):
            try:
                reset = datetime.fromtimestamp(int(headers["X-RateLimit-Reset"]), timezone.utc)
                retry = f" Retry after {reset:%Y-%m-%d %H:%M:%S} UTC."
            except (KeyError, TypeError, ValueError, OverflowError, OSError):
                seconds = headers.get("Retry-After", "")
                retry = f" Retry in {seconds} seconds." if seconds.isdecimal() else " Retry later."
            raise RateLimit(f"GitHub anonymous rate limit reached.{retry}") from exc
        raise ApiError(f"GitHub API {exc.code} for {path}") from exc
    except (urllib.error.URLError, OSError, ValueError) as exc:
        raise ApiError(f"Could not read the GitHub API response for {path}.") from exc


def gh_get(path):
    # gh owns authentication. Never request a token or relay its diagnostics.
    try:
        result = subprocess.run(
            ["gh", "api", "--hostname", "github.com", "--method", "GET", f"repos/{REPO}{path}"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30,
            env={**os.environ, "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1"})
    except FileNotFoundError as exc:
        raise ApiError("GitHub CLI (gh) is unavailable.") from exc
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ApiError("Could not complete the GitHub CLI request.") from exc
    if result.returncode:
        raise ApiError("GitHub CLI could not read the result. Check the gh login for github.com.")
    try:
        return json.loads(result.stdout)
    except ValueError as exc:
        raise ApiError("GitHub CLI returned an invalid response.") from exc


class GitHub:
    """One report uses the same quota across pages, polls and job details."""

    def __init__(self):
        self.limit = None
        self.error = None

    def request(self, path):
        if self.limit:
            return gh_get(path)
        try:
            return get(path)
        except RateLimit as exc:
            self.limit = str(exc)
        result = gh_get(path)
        print("Anonymous GitHub rate limit reached. Continuing with the existing gh login.", flush=True)
        return result

    def read(self, path, key=None):
        if self.error:
            return None
        try:
            data = self.request(path)
            items = data.get(key) if key and isinstance(data, dict) else data
            if not isinstance(items, list):
                raise ApiError(f"Invalid GitHub API response for {path}.")
            return items
        except ApiError as exc:
            self.error = f"{self.limit} {exc}" if self.limit else str(exc)
            return None


def created(run):
    return datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))


def runs(api, since=None, **query):
    """The newest page of runs; with ``since`` every page back to then: a busy
    day has more runs than one page, and the nightly one is among the oldest."""
    params = "&".join(f"{key}={value}" for key, value in {"per_page": PAGE_SIZE, **query}.items())
    listed, page = {}, 1
    while True:
        path = f"/actions/runs?{params}" + (f"&page={page}" if page > 1 else "")
        found = api.read(path, "workflow_runs")
        if found is None:
            break
        # By id: a run that starts meanwhile moves others to the next page.
        listed.update((run["id"], run) for run in found)
        if since is None or len(found) < PAGE_SIZE or created(found[-1]) < since:
            break
        page += 1
    # Files somebody chose (scripts/browser_on_github.py) say nothing about main.
    return [run for run in listed.values() if run["name"] in WORKFLOWS and not (run.get("display_title") or "").startswith("Browser files: ")]


def failures(run, api=None):
    """Failed jobs of a run, each with its failed tests (or other errors), and
    the names of the jobs that never started."""
    found, unstarted = [], []
    api = api or GitHub()
    for job in api.read(f"/actions/runs/{run['id']}/jobs", "jobs") or []:
        if job["conclusion"] in ("success", "skipped", None):
            continue
        notes = [note for note in (api.read(f"/check-runs/{job['id']}/annotations") or [])
                 if note["annotation_level"] == "failure" and not note["message"].startswith(NOISE)]
        if any(NO_RUNNER in note["message"] for note in notes):
            unstarted.append(job["name"])
            continue
        if job["conclusion"] == "cancelled" and not any(TIMED_OUT in note["message"] for note in notes):
            continue
        messages = []
        for note in notes:
            title = note.get("title") or ""
            messages.append((title + " :: " if title else "") + note["message"].strip())
        if not messages:
            steps = [step["name"] for step in job.get("steps", []) if step.get("conclusion") == "failure"]
            messages.append("failed step: " + (", ".join(steps) or "unknown") + " (log needs a GitHub login)")
        found.append((job["name"], job["html_url"], messages))
    return found, unstarted


def describe(run):
    when = run["created_at"].replace("T", " ").replace("Z", " UTC")
    return f"{run['name']:<16}  {run['event']:<17} {run['head_sha'][:8]}  {when}  {run['html_url']}"


def report(run, found, unstarted, partial):
    status = "RED" if found else "partial" if partial else "gap" if unstarted else "green"
    detail = f" (GitHub: {run['conclusion'] or run['status']}, details incomplete)" if partial else ""
    print(f"{status:<5} {describe(run)}{detail}")
    for job in unstarted:
        print(f"      job {job} never ran: GitHub had no machine for it. Nothing to repair; start it again.")
    for job, url, messages in found:
        print(f"      job {job}: {url}")
        for message in messages:
            lines = message.splitlines()
            print("        - " + lines[0][:300])
            for line in lines[1:12]:
                print("          " + line[:300])


def summarize(api, chosen, hours=None):
    red = gaps = shown = 0
    for run in chosen:
        if run["status"] != "completed":
            print(f"{run['status']} {describe(run)}")
            continue
        success = run["conclusion"] == "success"
        found, unstarted = ([], []) if success else failures(run, api)
        if hours is not None and run["conclusion"] == "cancelled" and not (found or unstarted or api.error):
            continue  # cancelled by a newer run or by hand, not by the time limit
        partial = not success and (bool(api.error) or not (found or unstarted))
        red += bool(found)
        gaps += bool(unstarted or partial)
        shown += 1
        report(run, found, unstarted, partial)
    if api.error:
        print(f"\nIncomplete CI report. {shown} completed runs listed, {red} confirmed red. {api.error}")
        return 1 if red else 2
    if hours is not None:
        if not shown:
            print(f"No completed run on main in the last {hours} hours.")
            return 2
        print(f"\n{red} of {shown} runs red." if red else f"\nNo run red, {gaps} of {shown} not complete." if gaps
              else f"\nAll {shown} runs green.")
    return 1 if red else 2 if gaps else 0


def recent(hours):
    api = GitHub()
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    chosen = [run for run in runs(api, since, branch="main") if run["status"] == "completed" and created(run) >= since]
    return summarize(api, chosen, hours)


def wait(sha):
    api = GitHub()
    deadline = time.monotonic() + WAIT_MINUTES * 60
    mine = []
    while True:
        listed = runs(api, head_sha=sha)
        if api.error:
            break  # Keep the last successful poll.
        mine = [run for run in listed if run["event"] == "push" and run["name"] == PUSH_WORKFLOW]
        if mine and all(run["status"] == "completed" for run in mine):
            break
        if time.monotonic() > deadline:
            api.error = (f"No finished push run for {sha[:8]} after {WAIT_MINUTES} minutes "
                         "(docs-only pushes start none).")
            break
        time.sleep(POLL_SECONDS)
    return summarize(api, mine)


def main():
    # A Windows console (cp1252) cannot print every character of a test's
    # failure text; it crashed the report of a red run.
    sys.stdout.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--hours", type=int, default=26)
    parser.add_argument("--wait", action="store_true", help="wait for the push run of --sha (default HEAD)")
    parser.add_argument("--sha", default="HEAD")
    args = parser.parse_args()
    if args.wait:
        sha = subprocess.run(["git", "rev-parse", args.sha], capture_output=True, text=True, check=True).stdout.strip()
        return wait(sha)
    return recent(args.hours)


if __name__ == "__main__":
    sys.exit(main())
