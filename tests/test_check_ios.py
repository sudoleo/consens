"""The iPhone app's check (scripts/check_ios.py): which warnings fail it.

The steps themselves need a Mac with Xcode and run in the CI's ios job.
"""
from contextlib import nullcontext
import os
import re
import subprocess
import sys

import pytest

from scripts import check_ios


def test_a_warning_in_the_app_fails_the_check_once(tmp_path):
    ios = tmp_path / "ios"
    own = f"{ios}/Consens/FilePicker.swift:44:23: warning: call to main actor-isolated instance method 'addAction'"
    output = "\n".join([
        own,
        "    |   `- warning: call to main actor-isolated instance method 'addAction' [#ActorIsolatedCall]",
        own,
        "/Applications/Xcode.app/Contents/Developer/Platforms/x.swift:1:1: warning: from Apple's SDK",
        "2026-12-10 22:59:55.625 appintentsmetadataprocessor[67970:1718213] warning: Metadata extraction skipped",
        f"{ios}/Consens/Shell.swift:10:5: error: not a warning",
    ])
    assert check_ios.own_warnings(output, ios) == [own]


def test_the_format_check_reads_every_swift_file_of_the_app():
    # A folder left out of SOURCES (a new target) would skip the lint unseen.
    swift = {
        path.relative_to(check_ios.IOS) for path in check_ios.IOS.rglob("*.swift")
        if not {"build", ".build"} & set(path.relative_to(check_ios.IOS).parts)
    }
    covered = {path for path in swift if any(path.is_relative_to(source) for source in check_ios.SOURCES)}
    assert swift and covered == swift, sorted(map(str, swift - covered))
    assert all((check_ios.IOS / source).exists() for source in check_ios.SOURCES)


def test_a_clean_build_has_none(tmp_path):
    assert check_ios.own_warnings("** BUILD SUCCEEDED **\n", tmp_path / "ios") == []


def test_quiet_xcodebuild_includes_failed_test_names():
    output = "Failing tests:\n\tExample.testInput()\n\tExample.testTabs()\n\n  Build log\n** TEST FAILED **"
    assert check_ios.reasons(output) == [
        "Failing tests:", "\tExample.testInput()", "\tExample.testTabs()", "** TEST FAILED **",
    ]


@pytest.fixture(autouse=True)
def isolated_simulator_lock(monkeypatch, tmp_path):
    monkeypatch.setattr(check_ios, "SIMULATOR_LOCK", tmp_path / "cache/check-ios.lock")
    if os.name == "nt":
        monkeypatch.setattr(check_ios, "simulator_queue", nullcontext)


@pytest.fixture
def mac(monkeypatch):
    monkeypatch.setattr(check_ios.sys, "platform", "darwin")
    monkeypatch.setattr(check_ios.shutil, "which", lambda name: name)


@pytest.mark.skipif(os.name == "nt", reason="macOS uses flock")
def test_a_surviving_child_keeps_the_simulator_until_it_exits(mac, monkeypatch, capsys):
    monkeypatch.setattr(check_ios, "QUEUE_MINUTES", 0)
    steps = []
    monkeypatch.setattr(check_ios, "run", lambda *args, lock_fd: steps.append(os.fstat(lock_fd)) or True)
    with check_ios.simulator_queue() as fd:
        child = subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.read()"],
                                 pass_fds=(fd,), stdin=subprocess.PIPE)
    try:
        assert check_ios.main(["--part", "ui"]) == 2
        assert not steps
        said = capsys.readouterr().out
        assert f"Queued behind PID {os.getpid()}" in said and "Gave up" in said
        assert child.poll() is None
    finally:
        child.communicate(timeout=10)
    assert check_ios.main(["--part", "app"]) == 0
    assert steps


def test_ci_waits_for_the_test_destination_and_stops_on_boot_failure(monkeypatch, mac):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    commands = []

    def run(label, command, strict, bundle, *, lock_fd):
        commands.append(command)
        return command[0] != "xcrun" or boot_ok

    monkeypatch.setattr(check_ios, "run", run)
    boot_ok = False
    assert check_ios.main([]) == 1
    assert commands[-1] == ["xcrun", "simctl", "bootstatus", check_ios.SIMULATOR, "-b"]
    boot_ok = True
    commands.clear()
    assert check_ios.main([]) == 0
    assert [cmd[0] for cmd in commands] == ["swift", "swift", "xcodebuild", "xcrun", "xcodebuild"]
    assert f"platform=iOS Simulator,name={commands[-2][3]}" in commands[-1]
    assert commands[-1][commands[-1].index("-parallel-testing-enabled") + 1] == "NO"
    monkeypatch.delenv("GITHUB_ACTIONS")
    commands.clear()
    assert check_ios.main([]) == 0
    assert [cmd[:2] for cmd in commands[2:]] == [["xcodebuild", "build-for-testing"], ["xcodebuild", "test-without-building"]]


def test_the_parts_of_the_ci_run_every_test_once(monkeypatch, mac):
    """What no part takes would never run in the CI, and nobody would notice."""
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    commands = []
    monkeypatch.setattr(check_ios, "run", lambda label, command, *args, **kwargs: commands.append(command) or True)
    workflow = (check_ios.ROOT / ".github/workflows/tests.yml").read_text(encoding="utf-8")
    parts = re.search(r"part: \[(.+)\]", workflow)[1].split(", ")
    assert parts == ["app", "ui"]
    shares = []
    for part in parts:
        commands.clear()
        assert check_ios.main(["--part", part]) == 0
        # Lint and ConsensKit once, the build and its warnings on every Mac.
        assert [cmd[0] for cmd in commands] == ["swift"] * (2 if part == "app" else 0) + ["xcodebuild"] * 2
        shares.append([option for option in commands[-1] if "-testing:" in option])
    # The UI tests in the one, everything else in the other.
    assert shares == [["-skip-testing:ConsensUITests"], ["-only-testing:ConsensUITests"]]
    with pytest.raises(SystemExit):
        check_ios.main(["--part", "kit"])


def test_a_failure_is_an_annotation_in_the_ci(monkeypatch, capsys):
    output = "Compiling\n/x/ios/Consens/Shell.swift:3:1: error: 50% gone\n** TEST FAILED **\n"
    # This test also runs in GitHub Actions, which sets the variable.
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    check_ios.annotate("iPhone app: tests", check_ios.reasons(output))
    assert capsys.readouterr().out == ""
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    check_ios.annotate("iPhone app: tests", check_ios.reasons(output))
    assert capsys.readouterr().out == (
        "::error title=iPhone app: tests::/x/ios/Consens/Shell.swift:3:1: error: 50%25 gone%0A** TEST FAILED **\n")


def test_a_failed_test_brings_its_message_from_the_result_bundle():
    tree = {"testNodes": [{"nodeType": "Test Plan", "name": "Consens", "children": [
        {"nodeType": "UI test bundle", "name": "ConsensUITests", "children": [
            {"nodeType": "Test Suite", "name": "FirstInputTests", "children": [
                {"nodeType": "Test Case", "name": "testFirstTouch()", "result": "Failed", "children": [
                    {"nodeType": "Failure Message", "name": 'XCTAssertEqual failed: ("Optional("")") is not equal'},
                ]},
                {"nodeType": "Test Case", "name": "testTabs()", "result": "Passed"},
            ]},
        ]},
    ]}]}
    assert check_ios.failure_messages(tree) == [
        'FirstInputTests.testFirstTouch(): XCTAssertEqual failed: ("Optional("")") is not equal']
    assert check_ios.failure_messages({}) == []


def test_the_app_test_writes_its_result_bundle(monkeypatch, mac):
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    calls = []
    monkeypatch.setattr(check_ios, "run", lambda label, command, strict, bundle, **kwargs:
                        calls.append((command, bundle)) or True)
    assert check_ios.main([]) == 0
    command, bundle = calls[-1]
    assert bundle == check_ios.RESULT_BUNDLE
    assert command[command.index("-resultBundlePath") + 1] == str(bundle)
    assert [b for _, b in calls[:-1]] == [None, None, None]


STUCK = "FirstInputTests.testTabs(): Failed to terminate io.consens.app:10553: Failed to terminate io.consens.app:0"
WRONG = "FirstInputTests.testTouch(): XCTAssertTrue failed"


@pytest.mark.parametrize("outcomes, runs, green", [
    ([[STUCK], []], 2, True),
    # Once: an app that really does not end stays red.
    ([[STUCK], [STUCK]], 2, False),
    ([[STUCK], [WRONG]], 2, False),
    ([[WRONG]], 1, False),
    ([[STUCK, WRONG]], 1, False),
    ([[]], 1, False),
])
def test_only_a_test_that_never_started_runs_again(monkeypatch, tmp_path, outcomes, runs, green):
    commands = []

    def xcodebuild(command, **kwargs):
        assert kwargs["pass_fds"] == (42,)
        commands.append(command)
        done = green and len(commands) == len(outcomes)
        return check_ios.subprocess.CompletedProcess(command, 0 if done else 65, "", "")

    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.setattr(check_ios.subprocess, "run", xcodebuild)
    monkeypatch.setattr(check_ios, "failed_tests", lambda bundle: outcomes[len(commands) - 1])
    command = ["xcodebuild", "test-without-building", "-only-testing:ConsensUITests", "-resultBundlePath", "x"]
    assert check_ios.run("tests", command, True, tmp_path / "Tests.xcresult", lock_fd=42) is green
    assert len(commands) == runs
    if runs == 2:
        assert commands[1] == ["xcodebuild", "test-without-building", "-resultBundlePath", "x",
                               "-only-testing:ConsensUITests/FirstInputTests/testTabs"]
