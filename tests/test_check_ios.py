"""The iPhone app's check (scripts/check_ios.py): which warnings fail it.

The steps themselves need a Mac with Xcode and run in the CI's ios job.
"""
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
    commands = []

    def run(label, command, strict):
        commands.append(command)
        return command[0] != "xcrun" or boot_ok

    monkeypatch.setattr(check_ios, "run", run)
    boot_ok = False
    assert check_ios.main() == 1
    assert commands[-1] == ["xcrun", "simctl", "bootstatus", check_ios.SIMULATOR, "-b"]
    boot_ok = True
    commands.clear()
    assert check_ios.main() == 0
    assert [cmd[0] for cmd in commands] == ["swift", "swift", "xcrun", "xcodebuild"]
    assert f"platform=iOS Simulator,name={commands[-2][3]}" in commands[-1]
    monkeypatch.delenv("GITHUB_ACTIONS")
    commands.clear()
    assert check_ios.main() == 0
    assert [cmd[0] for cmd in commands] == ["swift", "swift", "xcodebuild"]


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
