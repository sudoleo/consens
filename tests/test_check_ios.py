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
