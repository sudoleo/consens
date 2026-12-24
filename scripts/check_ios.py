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
  python scripts/check_ios.py --part ui-1/2    steps 3 and 4 with every second UI test

The CI runs the parts beside each other, each on a Mac of its own.

Exit code: 0 green, 1 a step failed, 2 no Xcode here.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
IOS = ROOT / "ios"
SOURCES = (
    "Consens", "ConsensWidget", "ConsensShare", "ConsensTests", "ConsensUITests",
    "ConsensKit/Package.swift", "ConsensKit/Sources", "ConsensKit/Tests",
)
# The CI's macOS image has the same device (.github/workflows/tests.yml, job ios).
SIMULATOR = "iPhone 18 Pro"
DESTINATION = f"platform=iOS Simulator,name={SIMULATOR}"
UI_TESTS = "ConsensUITests"
UI_TEST = re.compile(r"\b(?:final\s+)?class\s+(?P<suite>\w+)\s*:\s*XCTestCase|\bfunc\s+(?P<test>test\w+)\s*\(")
WARNING = re.compile(r"^(?P<path>/[^:\n]+\.swift):\d+:\d+: warning: .+$", re.M)
# On failure, the end of a step's output says why; the rest is build noise.
TAIL_LINES = 80
REASON = re.compile(r"error:|✘|recorded an issue|failed", re.I)
ANNOTATED_LINES = 20
# Quiet xcodebuild names a failed test but not its message; the bundle holds
# both, and the CI keeps it (with the screen recording) when the job fails.
RESULT_BUNDLE = IOS / "build" / "Tests.xcresult"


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


def ui_tests(ios: Path = IOS) -> list[str]:
    """Every UI test as xcodebuild's -only-testing takes it. Read from the
    sources, so a new test is in one of the parts without a list to keep."""
    found = []
    for file in sorted((ios / UI_TESTS).glob("*.swift")):
        suite = ""
        for match in UI_TEST.finditer(file.read_text(encoding="utf-8")):
            suite = match["suite"] or suite
            if match["test"]:
                found.append(f"{UI_TESTS}/{suite}/{match['test']}")
    return found


def selection(part: str) -> list[str]:
    """The tests of ``part`` as options for xcodebuild."""
    if not part:
        return []
    if part == "app":
        return [f"-skip-testing:{UI_TESTS}"]
    index, count = (int(number) for number in part.removeprefix("ui-").split("/"))
    return [f"-only-testing:{test}" for test in ui_tests()[index - 1::count]]


def annotate(title: str, lines: list[str]) -> None:
    """In GitHub Actions, a failure as an annotation: unlike the job's log,
    scripts/ci_status.py reads it without a login."""
    if os.environ.get("GITHUB_ACTIONS") == "true" and lines:
        text = "%0A".join(line.replace("%", "%25").replace("\r", "") for line in lines)
        print(f"::error title={title}::{text}")


def run(label: str, command: list[str], strict: bool, bundle: Path | None = None) -> bool:
    print(f"[ios] {label}", flush=True)
    if bundle:
        # xcodebuild refuses to write over an existing bundle.
        shutil.rmtree(bundle, ignore_errors=True)
    result = subprocess.run(command, cwd=IOS, capture_output=True, text=True, encoding="utf-8", errors="replace")
    output = result.stdout + result.stderr
    if result.returncode != 0:
        failures = failed_tests(bundle) if bundle else []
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


def _part(value: str) -> str:
    match = re.fullmatch(r"ui-(\d+)/(\d+)", value)
    if value not in ("", "app") and not (match and 1 <= int(match[1]) <= int(match[2])):
        raise argparse.ArgumentTypeError(f"{value!r}: expected app or ui-<n>/<count>, e.g. ui-1/2")
    return value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--part", default="", type=_part, help="app, or ui-<n>/<count>")
    part = parser.parse_args(argv).part
    if sys.platform != "darwin" or not shutil.which("xcodebuild"):
        print("[ios] The iPhone app is checked on a Mac with Xcode (docs/ios-app.md); the CI does it (job ios).")
        return 2
    xcodebuild = ["-quiet", "-project", "Consens.xcodeproj", "-scheme", "Consens",
                  "-destination", DESTINATION, "-derivedDataPath", "build"]
    steps = []
    if part in ("", "app"):
        steps += [
            ("Format (swift format lint)", ["swift", "format", "lint", "--strict", "--recursive", *SOURCES], False, None),
            ("ConsensKit (swift test)", ["swift", "test", "--package-path", "ConsensKit"], True, None),
        ]
    steps.append(("App (xcodebuild build-for-testing)", ["xcodebuild", "build-for-testing", *xcodebuild], True, None))
    # On a cold runner XCTest can time out connecting to the device services
    # while the simulator is still starting. Do not retry failed tests.
    if os.environ.get("GITHUB_ACTIONS") == "true":
        # It starts while the app is being built; the step waits for the rest.
        subprocess.Popen(["xcrun", "simctl", "boot", SIMULATOR], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        steps.append(("Simulator boot", ["xcrun", "simctl", "bootstatus", SIMULATOR, "-b"], False, None))
    steps.append(("App in the simulator (xcodebuild test)", [
        "xcodebuild", "test-without-building", *xcodebuild,
        # Use the booted destination. Cold clones competing for WebKit and the
        # software keyboard on the same runner distort first-touch tests.
        "-parallel-testing-enabled", "NO", *selection(part), "-resultBundlePath", str(RESULT_BUNDLE),
    ], True, RESULT_BUNDLE))
    for label, command, strict, bundle in steps:
        if not run(label, command, strict, bundle):
            return 1
    print("[ios] OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
