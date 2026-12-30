import runpy
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "ci_status.py"


def load(responses):
    script = runpy.run_path(str(SCRIPT), run_name="ci_status")
    script["failures"].__globals__["get"] = lambda path: responses[path]
    return script


def job(job_id, conclusion):
    return {"id": job_id, "name": f"job-{job_id}", "conclusion": conclusion,
            "html_url": f"https://example.test/{job_id}", "steps": []}


def note(message, title=""):
    return {"annotation_level": "failure", "message": message, "title": title}


def test_a_job_over_its_time_limit_is_red_and_a_cancelled_one_is_not():
    # Both end "cancelled"; only the time limit is a failure (a nightly
    # browser suite cut off by it went unseen by the CI watcher).
    script = load({
        "/actions/runs/1/jobs": {"jobs": [job(10, "cancelled"), job(11, "cancelled"), job(12, "success")]},
        "/check-runs/10/annotations": [
            note("The job has exceeded the maximum execution time of 35m0s"),
            note("The operation was canceled."),
            note("Still running when the time ran out:\ntests/e2e/test_c.py::test_hangs", "Suite cut off after 2 tests"),
        ],
        "/check-runs/11/annotations": [note("Canceling since a higher priority waiting request exists"),
                                       note("The operation was canceled.")],
    })
    found, unstarted = script["failures"]({"id": 1})
    assert unstarted == []
    assert [(name, messages) for name, _, messages in found] == [("job-10", [
        "The job has exceeded the maximum execution time of 35m0s",
        "Suite cut off after 2 tests :: Still running when the time ran out:\ntests/e2e/test_c.py::test_hangs",
    ])]


def test_a_job_github_had_no_machine_for_is_no_green_run(capsys):
    # The run counts as failed, the job as cancelled: the iPhone tests never
    # ran, and the report called the run green.
    from datetime import datetime, timezone

    run = {"id": 1, "name": "Regression tests", "status": "completed", "conclusion": "failure", "event": "push",
           "head_sha": "a" * 40, "html_url": "https://example.test/1",
           "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    jobs = {"jobs": [job(10, "cancelled"), job(12, "success")]}
    script = load({
        "/actions/runs?per_page=50&branch=main": {"workflow_runs": [run]},
        "/actions/runs/1/jobs": jobs,
        "/check-runs/10/annotations": [
            note("The job was not acquired by Runner of type hosted even after multiple attempts")],
        "/check-runs/11/annotations": [note("assert 1 == 2", "tests.test_a")],
    })
    assert script["recent"](26) == 2
    said = capsys.readouterr().out
    assert "green" not in said and "job-10 never ran" in said

    # A failed test beside it still makes the run red.
    jobs["jobs"].append(job(11, "failure"))
    assert script["recent"](26) == 1
    assert "tests.test_a :: assert 1 == 2" in capsys.readouterr().out


def test_the_report_names_a_red_computer_app_and_a_push_does_not_wait_for_it(capsys):
    # It has no push run: only the nightly one tells that main broke it.
    from datetime import datetime, timezone

    def run(run_id, name, event, conclusion):
        return {"id": run_id, "name": name, "status": "completed", "conclusion": conclusion, "event": event,
                "head_sha": "a" * 40, "html_url": f"https://example.test/{run_id}",
                "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}

    listed = {"workflow_runs": [run(1, "Regression tests", "push", "success"),
                                run(2, "Computer app", "schedule", "failure"),
                                run(3, "Deploy", "push", "failure")]}
    script = load({
        "/actions/runs?per_page=50&branch=main": listed,
        f"/actions/runs?per_page=50&head_sha={'a' * 40}": listed,
        "/actions/runs/2/jobs": {"jobs": [job(20, "failure")]},
        "/check-runs/20/annotations": [note("3", "tests/connect/screen.test.mjs")],
    })
    assert script["recent"](26) == 1
    said = capsys.readouterr().out
    assert "RED   Computer app" in said and "screen.test.mjs" in said and "Deploy" not in said
    assert script["wait"]("a" * 40) == 0
    assert "Computer app" not in capsys.readouterr().out


def test_requests_trust_certifi_besides_the_system_store(monkeypatch):
    # Windows' store lacked the issuer of api.github.com (2026-10-27): every
    # --wait after a push ended "unreachable" instead of green or red.
    import io
    import ssl
    import urllib.request

    import certifi

    seen = {}

    def urlopen(request, **kwargs):
        seen.update(kwargs)
        return io.BytesIO(b"{}")

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    script = runpy.run_path(str(SCRIPT), run_name="ci_status")
    assert script["get"]("/x") == {}
    trusted = seen["context"].get_ca_certs()
    bundle = ssl.create_default_context(cafile=certifi.where()).get_ca_certs()
    assert bundle and all(cert in trusted for cert in bundle)


def test_a_red_nightly_run_behind_a_full_page_of_pushes_is_seen(capsys):
    from datetime import datetime, timedelta, timezone

    now = datetime.now(timezone.utc)

    def run(run_id, event, conclusion, hours):
        return {"id": run_id, "name": "Regression tests", "status": "completed", "conclusion": conclusion,
                "event": event, "head_sha": "a" * 40, "html_url": f"https://example.test/{run_id}",
                "created_at": (now - timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")}

    pushes = [run(number, "push", "success", 1) for number in range(100, 150)]
    script = load({
        "/actions/runs?per_page=50&branch=main": {"workflow_runs": pushes},
        "/actions/runs?per_page=50&branch=main&page=2": {"workflow_runs": [
            pushes[-1], run(2, "schedule", "failure", 20), run(3, "push", "failure", 40)]},
        "/actions/runs/2/jobs": {"jobs": [job(20, "failure")]},
        "/check-runs/20/annotations": [note("assert 1 == 2", "tests.e2e.test_a")],
    })
    assert script["recent"](26) == 1
    said = capsys.readouterr().out
    assert "tests.e2e.test_a" in said and "1 of 51 runs red" in said


def _run(run_id, conclusion="success"):
    from datetime import datetime, timezone

    return {"id": run_id, "name": "Regression tests", "status": "completed" if conclusion else "in_progress",
            "conclusion": conclusion, "event": "push", "head_sha": "a" * 40,
            "html_url": f"https://example.test/run/{run_id}",
            "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}


def _limited(monkeypatch, responses, authenticated=(), *, code=403):
    import io
    import json
    import subprocess
    import urllib.error
    import urllib.request

    script = runpy.run_path(str(SCRIPT), run_name="ci_status")
    public, gh = iter(responses), iter(authenticated)
    calls = []

    def urlopen(request, **kwargs):
        calls.append(("public", request.full_url.removeprefix(script["API"])))
        data = next(public, None)
        if data is None:
            headers = ({"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1800000000"} if code == 403
                       else {"Retry-After": "45", "X-RateLimit-Reset": "unavailable"})
            raise urllib.error.HTTPError(request.full_url, code, "rate limit", headers, None)
        return io.BytesIO(json.dumps(data).encode())

    def gh_api(command, **kwargs):
        assert command[:-1] == ["gh", "api", "--hostname", "github.com", "--method", "GET"]
        assert command[-1].startswith("repos/sudoleo/consens/")
        assert kwargs["env"]["GH_PROMPT_DISABLED"] == "1"
        assert kwargs["stdin"] == kwargs["stderr"] == subprocess.DEVNULL
        assert kwargs["timeout"] > 0
        calls.append(("gh", command[-1].removeprefix("repos/sudoleo/consens")))
        data = next(gh, None)
        if isinstance(data, Exception):
            raise data
        if data is None:
            return subprocess.CompletedProcess(command, 1, b"private output", b"private diagnostic")
        return subprocess.CompletedProcess(command, 0, json.dumps(data).encode())

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(subprocess, "run", gh_api)
    return script, calls


def test_limit_retries_just_the_missing_request_and_keeps_using_gh(monkeypatch, capsys):
    script, calls = _limited(monkeypatch, [{"workflow_runs": [_run(1, "failure")]}], [
        {"jobs": [job(10, "failure")]}, [note("failed assertion")],
    ])
    assert script["recent"](26) == 1
    assert calls == [
        ("public", "/actions/runs?per_page=50&branch=main"),
        ("public", "/actions/runs/1/jobs"),
        ("gh", "/actions/runs/1/jobs"),
        ("gh", "/check-runs/10/annotations"),
    ]
    said = capsys.readouterr().out
    assert "existing gh login" in said and "failed assertion" in said
    assert "1 of 1 runs red" in said and "Incomplete" not in said


def test_limit_keeps_known_failures_and_later_run_links_without_gh(monkeypatch, capsys):
    script, calls = _limited(monkeypatch, [
        {"workflow_runs": [_run(1, "failure"), _run(2, "failure"), _run(3)]},
        {"jobs": [job(10, "failure"), job(11, "failure")]}, [note("first failure")],
    ])
    assert script["recent"](26) == 1
    said = capsys.readouterr().out
    assert "first failure" in said and "job-11" in said
    assert "partial" in said and "https://example.test/run/2" in said and "https://example.test/run/3" in said
    assert "Incomplete CI report" in said and "1 confirmed red" in said
    assert "UTC" in said and "Check the gh login" in said and "private" not in said
    assert calls[-1] == ("gh", "/check-runs/11/annotations")


def test_a_limit_on_another_page_preserves_the_first_without_claiming_all_green(monkeypatch, capsys):
    script, calls = _limited(monkeypatch, [{"workflow_runs": [_run(i) for i in range(50)]}],
                             [FileNotFoundError("private path")], code=429)
    assert script["recent"](26) == 2
    said = capsys.readouterr().out
    assert "50 completed runs listed" in said and "https://example.test/run/49" in said
    assert "Retry in 45 seconds" in said and "unavailable" in said and "private" not in said
    assert "All 50 runs green" not in said
    assert calls[-1] == ("gh", "/actions/runs?per_page=50&branch=main&page=2")


def test_limit_while_waiting_keeps_the_last_push_status(monkeypatch, capsys):
    import time

    monkeypatch.setattr(time, "sleep", lambda _: None)
    script, _ = _limited(monkeypatch, [{"workflow_runs": [_run(1, None)]}])
    assert script["wait"]("a" * 40) == 2
    said = capsys.readouterr().out
    assert "in_progress" in said and "https://example.test/run/1" in said
    assert "Incomplete CI report" in said and "green" not in said and "private" not in said
