"""Check the iPhone app (ios/, docs/ios-app.md): `.\\dev.ps1 check ios`.

Its steps, stopping at the first that fails:

  1. swift format lint --strict over the app's Swift files (ios/.swift-format)
  2. swift test: ConsensKit, the app's logic, on the Mac without a simulator
  3. xcodebuild build-for-testing: the app, its extensions and their tests
  4. xcodebuild test-without-building: those tests in the iOS simulator

Xcode 27.2 lets some warnings through -warnings-as-errors (a call into the
main actor from a function nested in a closure was one), so steps 2 and 3
also fail on any warning in a Swift file of ios/.

Needs a Mac with Xcode and the simulator named in DESTINATION.

  python scripts/check_ios.py                  all of it
  python scripts/check_ios.py --part app       steps 1 to 4 without the UI tests
  python scripts/check_ios.py --part ui        steps 3 and 4 with the UI tests only

The CI runs the parts beside each other, each on a Mac of its own.

Exit code: 0 green, 1 a step failed, 2 no Xcode or simulator unavailable.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
IOS = ROOT / "ios"
SOURCES = (
    "Consens", "ConsensWidget", "ConsensShare", "ConsensTests", "ConsensUITests",
    "ConsensKit/Package.swift", "ConsensKit/Sources", "ConsensKit/Tests",
)
# The CI's macOS image has the same device (.github/workflows/tests.yml, job ios).
SIMULATOR = "iPhone 18 Pro"
DESTINATION = f"platform=iOS Simulator,name={SIMULATOR}"
# CoreSimulator devices belong to the Mac user, across worktrees and TMPDIRs.
SIMULATOR_LOCK = Path.home() / "Library/Caches/consens/check-ios.lock"
QUEUE_MINUTES = 120
UI_TESTS = "ConsensUITests"
# The tests of a part, as options for xcodebuild.
PARTS = {"": [], "app": [f"-skip-testing:{UI_TESTS}"], "ui": [f"-only-testing:{UI_TESTS}"]}
WARNING = re.compile(r"^(?P<path>/[^:\n]+\.swift):\d+:\d+: warning: .+$", re.M)
# On failure, the end of a step's output says why; the rest is build noise.
TAIL_LINES = 80
REASON = re.compile(r"error:|✘|recorded an issue|failed", re.I)
ANNOTATED_LINES = 20
# Quiet xcodebuild names a failed test but not its message; the bundle holds
# both, and the CI keeps it (with the screen recording) when the job fails.
RESULT_BUNDLE = IOS / "build" / "Tests.xcresult"
# XCTest ends the last test's app before it starts the next one and gives that
# 60 s. On the CI's Mac the word that the app is gone can take longer, though
# it ended at once: the test then fails before its first line.
NOT_ENDED = re.compile(r"(?P<suite>\w+)\.(?P<test>\w+)\(\): Failed to terminate io\.consens\.app\b")


@contextmanager
def simulator_queue():
    import fcntl  # Only the Mac runs the checks.

    SIMULATOR_LOCK.parent.mkdir(parents=True, exist_ok=True)
    # Never unlink the file. A waiter may already have the old inode open.
    # Closing the last descriptor releases the lock, including on a crash.
    with SIMULATOR_LOCK.open("a+", encoding="utf-8") as lock:
        started = notice = time.monotonic()
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                now = time.monotonic()
                if now >= notice:
                    lock.seek(0)
                    owner = lock.read().strip() or "another iOS check"
                    print(f"[ios] Queued behind {owner} for {SIMULATOR}. Waiting for it to finish.", flush=True)
                    notice = now + 60
                if now - started >= QUEUE_MINUTES * 60:
                    raise TimeoutError(f"Gave up after {QUEUE_MINUTES} minutes waiting for {SIMULATOR}.") from None
                time.sleep(3)
        lock.truncate(0)
        lock.write(f"PID {os.getpid()} in {ROOT}")
        lock.flush()
        yield lock.fileno()


def own_warnings(output: str, ios: Path = IOS) -> list[str]:
    """The warning lines of the output that point into ``ios``, once each."""
    found = []
    for match in WARNING.finditer(output):
        if Path(match["path"]).resolve().is_relative_to(ios.resolve()) and match[0] not in found:
            found.append(match[0])
    return found


def reasons(output: str) -> list[str]:
    """The lines that say why a step failed, else its last lines."""
    lines = output.splitlines()
    # Quiet xcodebuild lists the test names on separate, indented lines.
    failures = []
    listing = False
    for line in lines:
        listing = line.strip() == "Failing tests:" or (listing and line.startswith((" ", "\t")) and bool(line.strip()))
        if listing or REASON.search(line):
            failures.append(line)
    return failures[:ANNOTATED_LINES] or lines[-ANNOTATED_LINES:]


def failure_messages(tree: dict) -> list[str]:
    """``Suite.test(): message`` for each failure in xcresulttool's test tree."""
    found = []

    def walk(node: dict, suite: str, test: str) -> None:
        kind = node.get("nodeType")
        if kind == "Test Suite":
            suite = node.get("name", suite)
        elif kind == "Test Case":
            test = node.get("name", test)
        elif kind == "Failure Message":
            found.append(f"{suite}.{test}: {node.get('name', '')}")
        for child in node.get("children", []):
            walk(child, suite, test)

    for node in tree.get("testNodes", []):
        walk(node, "", "")
    return found


def failed_tests(bundle: Path) -> list[str]:
    result = subprocess.run(
        ["xcrun", "xcresulttool", "get", "test-results", "tests", "--path", str(bundle)],
        capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode != 0:
        return []
    try:
        return failure_messages(json.loads(result.stdout))
    except ValueError:
        return []


def never_started(failures: list[str]) -> list[str]:
    """The options that run these tests again, if none of them got to its
    own lines (NOT_ENDED). With any other failure among them: none."""
    found = [NOT_ENDED.match(failure) for failure in failures]
    if not all(found):
        return []
    return list(dict.fromkeys(f"-only-testing:{UI_TESTS}/{match['suite']}/{match['test']}" for match in found))


def annotate(title: str, lines: list[str]) -> None:
    """In GitHub Actions, a failure as an annotation: unlike the job's log,
    scripts/ci_status.py reads it without a login."""
    if os.environ.get("GITHUB_ACTIONS") == "true" and lines:
        text = "%0A".join(line.replace("%", "%25").replace("\r", "") for line in lines)
        print(f"::error title={title}::{text}")


def run(label: str, command: list[str], strict: bool, bundle: Path | None = None,
        repeated: bool = False, *, lock_fd: int | None = None) -> bool:
    print(f"[ios] {label}", flush=True)
    if bundle:
        # xcodebuild refuses to write over an existing bundle.
        shutil.rmtree(bundle, ignore_errors=True)
    # A surviving xcodebuild still owns the simulator if the wrapper exits.
    result = subprocess.run(command, cwd=IOS, capture_output=True, text=True, encoding="utf-8", errors="replace",
                            pass_fds=() if lock_fd is None else (lock_fd,))
    output = result.stdout + result.stderr
    if result.returncode != 0:
        failures = failed_tests(bundle) if bundle else []
        again = never_started(failures) if not repeated else []
        if again:
            print("\n".join(failures))
            print(f"[ios] The simulator did not report the app's end in time. Once more: {', '.join(again)}", flush=True)
            rest = [option for option in command if "-testing:" not in option]
            return run(f"{label}, again", [*rest, *again], strict, bundle, repeated=True, lock_fd=lock_fd)
        print("\n".join(output.splitlines()[-TAIL_LINES:] + failures))
        print(f"[ios] {label} failed (exit {result.returncode}).")
        annotate(f"iPhone app: {label}", (failures + reasons(output))[:ANNOTATED_LINES])
        return False
    warnings = own_warnings(output) if strict else []
    if warnings:
        print("\n".join(warnings))
        print(f"[ios] {label}: {len(warnings)} warning(s) in ios/; they count as errors.")
        annotate(f"iPhone app: {label}, warnings", warnings[:ANNOTATED_LINES])
        return False
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--part", default="", choices=[part for part in PARTS if part])
    part = parser.parse_args(argv).part
    if sys.platform != "darwin" or not shutil.which("xcodebuild"):
        print("[ios] The iPhone app is checked on a Mac with Xcode (docs/ios-app.md); the CI does it (job ios).")
        return 2
    xcodebuild = ["-quiet", "-project", "Consens.xcodeproj", "-scheme", "Consens",
                  "-destination", DESTINATION, "-derivedDataPath", "build"]
    steps = []
    if part != "ui":
        steps += [
            ("Format (swift format lint)", ["swift", "format", "lint", "--strict", "--recursive", *SOURCES], False, None),
            ("ConsensKit (swift test)", ["swift", "test", "--package-path", "ConsensKit"], True, None),
        ]
    steps.append(("App (xcodebuild build-for-testing)", ["xcodebuild", "build-for-testing", *xcodebuild], True, None))
    # On a cold runner XCTest can time out connecting to the device services
    # while the simulator is still starting. Failed tests are not retried;
    # run() repeats only those that never started (NOT_ENDED).
    # Its first start takes the small runner's cores: beside a build, both
    # take several times as long.
    if os.environ.get("GITHUB_ACTIONS") == "true":
        steps.append(("Simulator boot", ["xcrun", "simctl", "bootstatus", SIMULATOR, "-b"], False, None))
    steps.append(("App in the simulator (xcodebuild test)", [
        "xcodebuild", "test-without-building", *xcodebuild,
        # Use the booted destination. Cold clones competing for WebKit and the
        # software keyboard on the same runner distort first-touch tests.
        "-parallel-testing-enabled", "NO", *PARTS[part], "-resultBundlePath", str(RESULT_BUNDLE),
    ], True, RESULT_BUNDLE))
    # The derived data and result bundle are shared even before the first
    # simulator test when two invocations use the same checkout.
    try:
        with simulator_queue() as lock_fd:
            for label, command, strict, bundle in steps:
                if not run(label, command, strict, bundle, lock_fd=lock_fd):
                    return 1
    except OSError as exc:
        print(f"[ios] Cannot run the iPhone check: {exc}")
        return 2
    print("[ios] OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
