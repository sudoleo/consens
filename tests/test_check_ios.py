"""The iPhone app's check (scripts/check_ios.py): which warnings fail it.

The steps themselves need a Mac with Xcode and run in the CI's ios job.
"""
import re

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


def test_ci_waits_for_the_test_destination_and_stops_on_boot_failure(monkeypatch):
    monkeypatch.setattr(check_ios.sys, "platform", "darwin")
    monkeypatch.setattr(check_ios.shutil, "which", lambda name: name)
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    commands, booting = [], []
    monkeypatch.setattr(check_ios.subprocess, "Popen", lambda command, **_kwargs: booting.append(command))

    def run(label, command, strict, bundle):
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
    # The simulator starts while the app is being built.
    assert booting[-1] == ["xcrun", "simctl", "boot", check_ios.SIMULATOR]
    assert f"platform=iOS Simulator,name={commands[-2][3]}" in commands[-1]
    assert commands[-1][commands[-1].index("-parallel-testing-enabled") + 1] == "NO"
    monkeypatch.delenv("GITHUB_ACTIONS")
    commands.clear()
    booting.clear()
    assert check_ios.main([]) == 0
    assert [cmd[:2] for cmd in commands[2:]] == [["xcodebuild", "build-for-testing"], ["xcodebuild", "test-without-building"]]
    assert not booting


def test_the_parts_of_the_ci_run_every_test_once(monkeypatch):
    """What no part takes would never run in the CI, and nobody would notice."""
    monkeypatch.setattr(check_ios.sys, "platform", "darwin")
    monkeypatch.setattr(check_ios.shutil, "which", lambda name: name)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    commands = []
    monkeypatch.setattr(check_ios, "run", lambda label, command, strict, bundle: commands.append(command) or True)
    workflow = (check_ios.ROOT / ".github/workflows/tests.yml").read_text(encoding="utf-8")
    parts = re.search(r"part: \[(.+)\]", workflow)[1].split(", ")
    assert parts[0] == "app"
    shares = []
    for part in parts:
        commands.clear()
        assert check_ios.main(["--part", part]) == 0
        # Lint and ConsensKit once, the build and its warnings on every Mac.
        assert [cmd[0] for cmd in commands] == ["swift"] * (2 if part == "app" else 0) + ["xcodebuild"] * 2
        shares.append([option for option in commands[-1] if "-testing:" in option])
    # Everything but the UI tests in one part, every UI test in exactly one other.
    assert shares[0] == ["-skip-testing:ConsensUITests"]
    written = [name for file in (check_ios.IOS / "ConsensUITests").glob("*.swift")
               for name in re.findall(r"func (test\w+)\(", file.read_text(encoding="utf-8"))]
    dealt = [option.rsplit("/", 1)[1] for share in shares[1:] for option in share]
    assert written and sorted(dealt) == sorted(written)
    assert all(shares[1:])
    for wrong in ("ui-0/2", "ui-3/2", "ui-1", "kit"):
        with pytest.raises(SystemExit):
            check_ios.main(["--part", wrong])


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


def test_the_app_test_writes_its_result_bundle(monkeypatch):
    monkeypatch.setattr(check_ios.sys, "platform", "darwin")
    monkeypatch.setattr(check_ios.shutil, "which", lambda name: name)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    calls = []
    monkeypatch.setattr(check_ios, "run", lambda label, command, strict, bundle: calls.append((command, bundle)) or True)
    assert check_ios.main([]) == 0
    command, bundle = calls[-1]
    assert bundle == check_ios.RESULT_BUNDLE
    assert command[command.index("-resultBundlePath") + 1] == str(bundle)
    assert [b for _, b in calls[:-1]] == [None, None, None]
