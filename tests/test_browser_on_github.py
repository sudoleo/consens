"""Chosen browser files on GitHub (scripts/browser_on_github.py): which choice
is accepted, and that only tests that ran on this very commit count as green."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from scripts import browser_on_github as github

COMMIT = "a" * 40
FILES = ["tests/e2e/test_a.py", "tests/e2e/test_b.py"]


@pytest.fixture
def root(tmp_path, monkeypatch):
    (tmp_path / "tests/e2e").mkdir(parents=True)
    (tmp_path / ".github/workflows").mkdir(parents=True)
    (tmp_path / ".github/workflows/tests.yml").write_text("- browser-files\n")
    for file in FILES:
        (tmp_path / file).touch()
    monkeypatch.setattr(github, "ROOT", tmp_path)
    monkeypatch.setattr(github.time, "sleep", lambda _: None)
    return tmp_path


def test_a_choice_of_existing_files_is_taken_once_each(root):
    assert github.chosen("tests/e2e/test_a.py, tests/e2e/test_b.py,tests/e2e/test_a.py,", root) == FILES


@pytest.mark.parametrize("value", [
    "", " , ", "tests/e2e", "tests/e2e/", "tests/e2e/conftest.py", "tests/e2e/measure_x.py", "tests/test_a.py",
    "tests/e2e/../test_a.py", "/tests/e2e/test_a.py", "tests/e2e/test_missing.py", "tests/e2e/test_a.py::test_x",
    "tests/e2e/test_a.py -k nothing", "tests/e2e/test_a.py;id", "tests/e2e/test_$(id).py", "tests/e2e/test_a.py\nX=1", "--collect-only",
])
def test_every_other_choice_is_refused_in_the_job(root, monkeypatch, capsys, value):
    monkeypatch.setenv("BROWSER_FILES", value)
    monkeypatch.setattr(github.chosen, "__defaults__", (root,))
    assert github.main(["--accept"]) == 1
    out = capsys.readouterr().out
    assert out.startswith("::error title=Wrong choice of files::") and "BROWSER_TESTS" not in out and out.count("\n") == 1


def test_a_link_and_too_many_files_are_refused(root):
    (root / "tests/e2e/test_link.py").symlink_to(root / FILES[0])
    with pytest.raises(github.Refused, match="There is no"):
        github.chosen("tests/e2e/test_link.py", root)
    many = [f"tests/e2e/test_{number}.py" for number in range(github.MAX_FILES + 1)]
    for file in many:
        (root / file).touch()
    with pytest.raises(github.Refused, match="too many"):
        github.chosen(",".join(many), root)


def _junit(path, *cases):
    path.write_text("<testsuites><testsuite>" + "".join(
        f'<testcase classname="tests.e2e.{module}" name="x">{inner}</testcase>' for module, inner in cases) + "</testsuite></testsuites>")
    return path


def test_the_job_names_its_numbers_and_files_that_ran_nothing(tmp_path, capsys):
    report = _junit(tmp_path / "r.xml", ("test_a", ""), ("test_a.TestX", '<failure message="no"/>'), ("test_b", "<skipped/>"))
    assert github.result(FILES, report) == 0
    assert "1 passed, 1 failed, 1 skipped%0ANothing ran in: tests/e2e/test_b.py" in capsys.readouterr().out


def test_a_job_without_any_test_is_red(tmp_path, capsys):
    assert github.result(FILES, _junit(tmp_path / "r.xml", ("test_a", "<skipped/>"))) == 1
    assert "::error title=Nothing checked" in capsys.readouterr().out
    assert github.result(FILES, _junit(tmp_path / "r.xml")) == 1
    assert github.result(FILES, tmp_path / "missing.xml") == 1


class GitHub:
    """What the API answers; records what was started."""

    def __init__(self, monkeypatch, *, conclusion="success", sha=COMMIT, notes=None, going=0, status="", heads=None, polls=1):
        self.started, self.polls = [], polls
        self.conclusion, self.sha, self.going = conclusion, sha, going
        self.title = "Browser files: x"
        self.notes = [{"title": "Browser tests", "message": "3 passed, 0 failed, 0 skipped", "annotation_level": "notice"}] if notes is None else notes
        answers = {"status": status, "remote": "https://github.com/someone/project.git\n",
                   "ls-remote": "".join(f"{sha}\trefs/heads/{name}\n" for name, sha in (heads or {"work": COMMIT}).items())}
        monkeypatch.setattr(github, "output", lambda *command: answers.get(command[1]) if command[1] in answers
                            else "work\n" if "--abbrev-ref" in command else COMMIT + "\n")
        monkeypatch.setattr(github, "gh", self.answer)

    def answer(self, path, **fields):
        if path.endswith("/dispatches"):
            self.started.append(fields)
            return {"workflow_run_id": 7}
        if "status=" in path:
            return {"workflow_runs": [{"display_title": "Browser files: x"}] * (self.going if "queued" in path else 0) + [{"display_title": "other"}] * 9}
        if path.endswith("/annotations?per_page=100"):
            return self.notes
        if "/jobs" in path:
            return {"jobs": [{"id": 1, "name": "backend (1)", "conclusion": "skipped"},
                             {"id": 2, "name": "browser-and-rules (1)", "conclusion": self.conclusion, "started_at": "2027-01-01T10:00:05Z",
                              "completed_at": "2027-01-01T10:03:05Z", "steps": [{"name": github.TEST_STEP, "conclusion": self.conclusion,
                                                                                "started_at": "2027-01-01T10:01:35Z", "completed_at": "2027-01-01T10:03:00Z"}]}]}
        self.polls -= 1
        return {"id": 7, "display_title": self.title if self.polls <= 0 else "Regression tests", "created_at": "2027-01-01T10:00:00Z", "head_sha": self.sha,
                "status": "completed" if self.polls <= 0 else "in_progress", "conclusion": self.conclusion if self.polls <= 0 else None}


def call(root, monkeypatch, *arguments):
    monkeypatch.setattr(github.chosen, "__defaults__", (root,))
    return github.main(list(arguments) or ["--files", ",".join(FILES)])


def test_a_green_run_of_this_commit_is_green_with_its_times(root, monkeypatch, capsys):
    api = GitHub(monkeypatch, polls=3)
    assert call(root, monkeypatch) == 0
    assert api.started == [{"ref": "work", "inputs": {"suite": "browser-files", "files": ",".join(FILES)}, "return_run_details": True}]
    out = capsys.readouterr().out
    assert f"GREEN for {COMMIT}" in out and "3 passed" in out and "actions/runs/7" in out
    assert "5 s waiting for a machine, 95 s setup, 85 s tests" in out


@pytest.mark.parametrize("answer, code, said", [
    ({"sha": "b" * 40}, 2, "the run checked " + "b" * 40),
    ({"conclusion": "cancelled", "notes": []}, 2, "ended as cancelled"),
    ({"conclusion": "success", "notes": []}, 2, "NO RESULT"),
    ({"conclusion": "failure", "notes": [{"title": "tests.e2e.test_a", "message": "test_x\nat line 3", "annotation_level": "failure"}]}, 1, "tests.e2e.test_a: test_x"),
    ({"conclusion": "failure", "notes": []}, 1, "failed step: " + github.TEST_STEP),
])
def test_nothing_else_is_green(root, monkeypatch, capsys, answer, code, said):
    GitHub(monkeypatch, **answer)
    assert call(root, monkeypatch) == code
    out = capsys.readouterr().out
    assert said in out and "GREEN" not in out


def test_an_answer_nobody_expected_is_no_red_test(root, monkeypatch, capsys):
    GitHub(monkeypatch)
    monkeypatch.setattr(github, "timing", lambda *_: {}["steps"])
    assert call(root, monkeypatch) == 2
    assert "unknown form (KeyError" in capsys.readouterr().out


def test_not_waiting_names_the_call_for_later_and_is_not_green(root, monkeypatch, capsys):
    GitHub(monkeypatch, polls=2)
    assert call(root, monkeypatch, "--files", FILES[0], "--no-wait") == 2
    assert "check browser -OnGitHub -Run 7" in capsys.readouterr().out
    assert call(root, monkeypatch, "--run", "7", "--no-wait") == 0


def test_the_result_of_another_kind_of_run_is_not_taken(root, monkeypatch, capsys):
    GitHub(monkeypatch).title = "Regression tests"
    assert call(root, monkeypatch, "--run", "7") == 2
    assert "not one of chosen browser files" in capsys.readouterr().out


@pytest.mark.parametrize("answer, said", [
    ({"status": " M app.py\n?? new.py\n"}, "Not committed here: app.py, new.py"),
    ({"heads": {"work": "b" * 40}}, "Push it first"),
    ({"going": github.MAX_RUNS}, "going on GitHub already"),
])
def test_what_github_could_not_check_is_not_started(root, monkeypatch, capsys, answer, said):
    api = GitHub(monkeypatch, **answer)
    assert call(root, monkeypatch) == 2
    assert said in capsys.readouterr().out and not api.started


def test_a_branch_from_before_this_way_is_told_to_merge_main(root, monkeypatch, capsys):
    (root / ".github/workflows/tests.yml").write_text("- browser-and-rules\n")
    api = GitHub(monkeypatch)
    assert call(root, monkeypatch) == 2
    assert "Merge origin/main" in capsys.readouterr().out and not api.started


def test_a_commit_on_another_branch_starts_from_there(root, monkeypatch):
    api = GitHub(monkeypatch, heads={"work": "b" * 40, "same": COMMIT})
    assert call(root, monkeypatch) == 0
    assert api.started[0]["ref"] == "same"


@pytest.mark.parametrize("code, error, said", [
    (None, "", "gh) is missing"), (4, "To get started with GitHub CLI, please run:  gh auth login", "not signed in"),
    (1, "gh: Bad credentials (HTTP 401)", "not signed in"), (1, "gh: Not Found (HTTP 404)", "GitHub refused"),
])
def test_without_gh_or_its_login_the_reason_is_said(monkeypatch, code, error, said):
    def run(*_, **__):
        if code is None:
            raise FileNotFoundError
        return subprocess.CompletedProcess([], code, "", error)

    monkeypatch.setattr(subprocess, "run", run)
    with pytest.raises(github.Refused) as refusal:
        github.gh("user")
    assert said in str(refusal.value)


def test_what_is_typed_into_the_workflow_reaches_no_shell_text():
    text = (Path(github.__file__).parents[1] / ".github/workflows/tests.yml").read_text(encoding="utf-8")
    uses = [line.strip() for line in text.splitlines() if "inputs.files" in line]
    assert [line for line in uses if line != "BROWSER_FILES: ${{ inputs.files }}"] == [
        "run-name: \"${{ inputs.suite == 'browser-files' && format('Browser files: {0}', inputs.files) || '' }}\""]
    assert f"- name: {github.TEST_STEP}\n" in text and f"\n  {github.JOB}:\n" in text


PWSH = shutil.which("pwsh")


@pytest.mark.skipif(not PWSH or sys.platform not in ("darwin", "win32"), reason="PowerShell entry point on Windows or macOS")
@pytest.mark.parametrize("arguments, code, said", [
    (["-TestPath", "tests/e2e/test_a.py,tests/e2e/test_b.py", "-OnGitHub"], 7, ["--files", ",".join(FILES)]),
    (["-OnGitHub", "-Run", "53211873243", "-NoWait"], 7, ["--run", "53211873243", "--no-wait"]),
    (["-OnGitHub"], 1, "Name the files"),
    (["-NoWait", "-TestPath", "tests/e2e/test_a.py"], 1, "belong to -OnGitHub"),
])
def test_dev_ps1_hands_the_choice_on_and_keeps_the_exit_code(root, arguments, code, said):
    shutil.copy2(Path(github.__file__).parents[1] / "dev.ps1", root / "dev.ps1")
    (root / "scripts").mkdir()
    (root / "scripts/browser_on_github.py").write_text("import json, sys\nprint(json.dumps(sys.argv[1:]))\nsys.exit(7)\n")
    done = subprocess.run([PWSH, "-NoProfile", "-File", str(root / "dev.ps1"), "check", "browser", *arguments],
                          capture_output=True, text=True, timeout=45, env={**os.environ, "JAVA_HOME": ""})
    assert done.returncode == code, done.stdout + done.stderr
    assert (json.dumps(said) in done.stdout) if isinstance(said, list) else said in done.stderr
    assert "[dev] OK" not in done.stdout
