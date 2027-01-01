"""Exercise the PowerShell entry point with disposable command-line tools.

No npm installation, browser, emulator or external service is used here.
The real script is run in a checkout path containing spaces, on each available
PowerShell version on Windows and with pwsh on macOS. Failure propagation and
caller state are observable at the process boundary instead of being asserted
from source strings.
"""

import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time

import pytest


ROOT = Path(__file__).resolve().parents[1]
WINDOWS = os.name == "nt"
# The Linux CI image ships pwsh too, but nobody runs dev.ps1 there.
SHELLS = [shutil.which(name) for name in ("pwsh", "powershell")]
SHELLS = [shell for shell in SHELLS if shell] if WINDOWS or sys.platform == "darwin" else []
pytestmark = pytest.mark.skipif(not SHELLS, reason="PowerShell entry point on Windows or macOS")
VENV_PYTHON = "venv\\Scripts\\python.exe" if WINDOWS else "venv/bin/python"
QUEUE_MUTEX = "consensio-dev-emulator-9876" if WINDOWS else "Global\\consensio-dev-emulator-9876"
VAD_WEIGHTS = "node_modules/@jorastechnologies/silvero-vad-js/weights/silero_vad_v5.bin"


@pytest.fixture(params=SHELLS or [None], ids=lambda value: Path(value).stem if value else "unavailable")
def cli(tmp_path, request):
    root = tmp_path / "checkout with spaces"
    root.mkdir()
    shutil.copy2(ROOT / "dev.ps1", root / "dev.ps1")
    python_dir = root / "venv" / ("Scripts" if WINDOWS else "bin")
    python_dir.mkdir(parents=True)
    if WINDOWS:
        shutil.copy2(sys.executable, python_dir / "python.exe")
    else:
        # A copied macOS interpreter no longer finds its libpython next to it.
        (python_dir / "python").symlink_to(Path(sys.executable).resolve())
    config = Path(sys.prefix) / "pyvenv.cfg"
    if config.exists():
        shutil.copy2(config, python_dir.parent / "pyvenv.cfg")
    else:
        (python_dir.parent / "pyvenv.cfg").write_text(
            f"home = {Path(sys._base_executable).parent}\ninclude-system-site-packages = false\n",
            encoding="utf-8",
        )

    for relative in ("tests/js/example.test.mjs", "tests/e2e/test_example.py", "tests/test_example.py", "tests/rules/firestore.rules.test.mjs",
                     "node_modules/vitest/vitest.mjs", "node_modules/esbuild/package.json", VAD_WEIGHTS):
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    (root / "app/core").mkdir(parents=True)
    shutil.copy2(ROOT / "app/core/e2e_profile.py", root / "app/core/e2e_profile.py")
    (root / "app/services").mkdir()
    (root / "app/services/agent_tokens.py").write_text("def encoding(): return None\n", encoding="utf-8")
    (root / "firebase.json").write_text(json.dumps({
        "emulators": {"firestore": {"host": "127.0.0.1", "port": 9876},
                      "logging": {"port": 9877}, "hub": {"port": 9878}}
    }), encoding="utf-8")
    (root / "playwright").mkdir()
    (root / "playwright/sync_api.py").write_text(
        "from contextlib import contextmanager\nfrom types import SimpleNamespace\n"
        "@contextmanager\ndef sync_playwright():\n"
        "    yield SimpleNamespace(chromium=SimpleNamespace(executable_path=__file__))\n",
        encoding="utf-8",
    )
    (root / "uvicorn.py").touch()
    (root / "pytest.py").write_text(
        "if __name__ == '__main__':\n"
        "    import fake_tools\n    fake_tools.main('pytest')\n", encoding="utf-8",
    )
    (root / "fake_tools.py").write_text('''
import json, os, subprocess, sys, time

def record(tool, args):
    with open(os.environ['DEV_LOG'], 'a', encoding='utf-8') as stream:
        stream.write(json.dumps({'tool': tool, 'args': args, 'cwd': os.getcwd(), 'time': time.time(),
            'env': {key: os.environ.get(key) for key in (
                'RUN_E2E', 'UNIT_TEST_MODE', 'E2E_TEST_MODE', 'FIRESTORE_EMULATOR_HOST',
                'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'FIREBASE_PROJECT_ID',
                'GOOGLE_APPLICATION_CREDENTIALS', 'PYTHONUTF8')}}) + '\\n')

def main(tool, args=None):
    args = sys.argv[1:] if args is None else args
    record(tool, args)
    if tool == 'java':
        print('openjdk 21.0.8')
    if tool == 'firebase':
        failure = os.environ.get('DEV_FAIL')
        if failure in ('hub-collision', 'old-log') and not os.path.exists('claimed'):
            from datetime import datetime, timezone
            open('claimed', 'w').close()
            at = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z') if failure == 'hub-collision' else '2020-01-01T10:00:00.000Z'
            with open('firebase-debug.log', 'w') as stream:
                stream.write(f'[debug] [{at}] Error: listen EADDRINUSE: address already in use ::1:9878')
            print('Error: An unexpected error has occurred.')
            raise SystemExit(2)
        claims = os.path.getsize('claimed') if os.path.exists('claimed') else 0
        if claims < {'port-taken': 1, 'during-script': 1, 'port-taken-often': 3}.get(failure, 0):
            with open('claimed', 'a') as stream:
                stream.write('x')
            if failure == 'during-script':
                print('Running script: test')
            print('Error: Could not start Firestore Emulator, port taken.')
            raise SystemExit(1)
        record('emulator-start', [])
        lost = failure == 'emulator-lost' and not os.path.exists('claimed')
        if lost:
            open('claimed', 'w').close()
        with open('firestore-debug.log', 'w') as stream:
            stream.write('java.net.BindException: Address already in use' if lost else 'API endpoint: http://127.0.0.1:9876')
        if failure == 'killed':
            # Like the real emulator: a process group of its own.
            emulator = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], start_new_session=True)
            with open('emulator.pid', 'w') as stream:
                stream.write(str(emulator.pid))
        print('Running script: test')
        try:
            code = subprocess.run(args[-1], shell=True).returncode
        finally:
            record('emulator-stop', [])
        raise SystemExit(code)
    failure = os.environ.get('DEV_FAIL')
    if tool == 'pytest' and failure in ('stall', 'slow', 'killed'):
        for turn in range(1 if failure != 'slow' else 8):
            with open(os.environ['E2E_PROGRESS_LOG'], 'a') as stream:
                stream.write(f'1.0 start tests/e2e/measure_x.py::test_{turn}\\n')
            time.sleep(0.5 if failure == 'slow' else 60)
    if tool == 'node' and os.environ.get('DEV_HOLD'):
        time.sleep(float(os.environ['DEV_HOLD']))
    if failure == tool or (tool == 'npm' and failure == 'npm-' + args[0]):
        raise SystemExit(23)

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2:])
''', encoding="utf-8")
    # `check changed` runs the plan of scripts/check_changed.py. Which tests a
    # change selects is tested in tests/test_check_changed.py; here the
    # script hands dev.ps1 the plan the case names.
    (root / "scripts").mkdir()
    for script in ("emulator_ready.py", "emulator_guard.py", "browser_on_github.py"):
        shutil.copy2(ROOT / "scripts" / script, root / "scripts" / script)
    (root / "scripts/check_changed.py").write_text('''
import os, sys
sys.path.insert(0, os.getcwd())
import fake_tools
fake_tools.record('check_changed', sys.argv[1:])
if os.environ.get('DEV_FAIL') == 'check_changed':
    raise SystemExit(2)
print('[changed] the plan of this case')
with open(sys.argv[sys.argv.index('--plan') + 1], 'w', encoding='utf-8') as stream:
    stream.write(os.environ['DEV_PLAN'])
''', encoding="utf-8")
    commands = root / "tools"
    commands.mkdir()
    for name in ("node", "npm", "java", "firebase"):
        if WINDOWS:
            (commands / f"{name}.cmd").write_text(
                f'@echo off\n"{sys.executable}" "{root / "fake_tools.py"}" {name} %*\nexit /b %errorlevel%\n',
                encoding="utf-8",
            )
        else:
            tool = commands / name
            tool.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{root / "fake_tools.py"}" {name} "$@"\n', encoding="utf-8")
            tool.chmod(0o755)

    def run(target, *, failure="", test_path="", command="check", inherited=True, queued=None, plan=None, base=""):
        env = os.environ.copy()
        env["LOCALAPPDATA" if WINDOWS else "HOME"] = str(tmp_path)
        env["TMPDIR"] = str(tmp_path)
        env.update({
            "PATH": str(commands) + os.pathsep + env.get("PATH", ""),
            "JAVA_HOME": "", "DEV_SCRIPT": str(root / "dev.ps1"),
            "DEV_LOG": str(tmp_path / "calls.jsonl"), "DEV_STATE": str(tmp_path / "state.json"),
            "DEV_TARGET": target, "DEV_COMMAND": command, "DEV_TEST_PATH": test_path,
            "DEV_PLAN": json.dumps(plan or {}), "DEV_BASE": base,
            "DEV_FAIL": failure, "RUN_E2E": "inherited-run", "UNIT_TEST_MODE": "inherited-unit", "PYTHONUTF8": "0",
            "E2E_TEST_MODE": "inherited-e2e", "FIRESTORE_EMULATOR_HOST": "inherited-host:1234",
            "GOOGLE_APPLICATION_CREDENTIALS": "inherited-credential.json",
            "GOOGLE_CLOUD_PROJECT": "inherited-project", "GCLOUD_PROJECT": "inherited-gcloud",
            "FIREBASE_PROJECT_ID": "inherited-firebase",
        })
        if not inherited:
            for key in ("RUN_E2E", "UNIT_TEST_MODE", "E2E_TEST_MODE", "FIRESTORE_EMULATOR_HOST",
                        "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT",
                        "FIREBASE_PROJECT_ID"):
                env.pop(key, None)
        script = """
$originalPath = $env:PATH
$base = @{}
if ($env:DEV_BASE) { $base.Base = $env:DEV_BASE }
& $env:DEV_SCRIPT $env:DEV_COMMAND $env:DEV_TARGET -TestPath $env:DEV_TEST_PATH @base
$code = $LASTEXITCODE
$state = @{ cwd = (Get-Location).Path; originalPath = $originalPath; env = @{} }
foreach ($name in @('PATH', 'RUN_E2E', 'UNIT_TEST_MODE', 'E2E_TEST_MODE',
    'FIRESTORE_EMULATOR_HOST', 'GOOGLE_APPLICATION_CREDENTIALS',
    'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'FIREBASE_PROJECT_ID', 'PYTHONUTF8')) {
    $state.env[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$state | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $env:DEV_STATE -Encoding UTF8
exit $code
"""
        argv = [request.param, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script]
        if queued is None:
            result = subprocess.run(argv, cwd=tmp_path, env=env, capture_output=True, text=True, timeout=45)
        else:
            result = _run_announcing_the_queue(argv, tmp_path, env, queued)
        state = json.loads(Path(env["DEV_STATE"]).read_text(encoding="utf-8-sig"))
        assert state["cwd"] == str(tmp_path), result.stdout + result.stderr
        expected = {key: env.get(key) for key in state["env"]}
        # pwsh prepends its own runtime directory at shell startup, before
        # dev.ps1 runs; compare against the actual caller's PATH.
        expected["PATH"] = state["originalPath"]
        assert state["env"] == expected
        log = Path(env["DEV_LOG"])
        calls = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()] if log.exists() else []
        return result, calls

    run.shell = request.param
    return root, run


def test_frontend_runs_tests_then_build_check_from_repository_root(cli):
    root, run = cli
    result, calls = run("frontend", test_path="tests/js/example.test.mjs")
    assert result.returncode == 0, result.stdout + result.stderr
    assert [(call["tool"], call["args"]) for call in calls] == [
        ("npm", ["test", "--", "tests/js/example.test.mjs"]), ("npm", ["run", "build:check"])
    ]
    assert all(call["cwd"] == str(root) for call in calls)


@pytest.mark.parametrize("failure,expected_calls", [("npm-test", 1), ("npm-run", 2)])
def test_frontend_preserves_failure_and_stops(cli, failure, expected_calls):
    _, run = cli
    result, calls = run("frontend", failure=failure)
    assert result.returncode == 23, result.stdout + result.stderr
    assert len(calls) == expected_calls
    assert "[dev] OK" not in result.stdout


@pytest.mark.parametrize("failure", ["", "pytest"])
def test_backend_isolates_inherited_e2e_flags_and_restores_caller(cli, failure):
    _, run = cli
    result, calls = run("backend", failure=failure, test_path="tests/test_example.py")
    assert result.returncode == (23 if failure else 0), result.stdout + result.stderr
    assert len(calls) == 1
    assert calls[0]["args"] == ["tests/test_example.py", "-q"]
    assert calls[0]["env"]["UNIT_TEST_MODE"] == "1"
    assert calls[0]["env"]["RUN_E2E"] is None
    assert calls[0]["env"]["E2E_TEST_MODE"] is None


def beside(workers):
    """The options that run test files side by side."""
    return ["-n", str(workers), "--dist", "loadfile"] if workers > 1 else []


CORES = os.cpu_count() or 1
BACKEND_WORKERS = min(8, CORES * 2 // 3)
BROWSER_WORKERS = min(6, CORES // 2)


def test_several_test_paths_run_in_one_call(cli):
    root, run = cli
    (root / "tests/test_other.py").touch()
    (root / "tests/e2e/test_other.py").touch()
    result, calls = run("backend", test_path="tests/test_example.py,tests/test_other.py")
    assert result.returncode == 0, result.stdout + result.stderr
    assert calls[0]["args"] == ["tests/test_example.py", "tests/test_other.py", "-q", *beside(min(BACKEND_WORKERS, 2))]
    # The call `check changed` prints for the browser tests it names.
    result, calls = run("browser", test_path="tests/e2e/test_example.py,tests/e2e/test_other.py")
    assert result.returncode == 0, result.stdout + result.stderr
    assert calls[-4]["args"][-1] == " ".join(
        [f"{VENV_PYTHON} scripts/emulator_ready.py && {VENV_PYTHON} -m pytest tests/e2e/test_example.py tests/e2e/test_other.py -q", *beside(min(BROWSER_WORKERS, 2))])
    result, calls = run("backend", test_path="tests/test_example.py,tests/e2e/test_other.py")
    assert result.returncode == 1 and "Use check browser" in result.stderr


@pytest.mark.parametrize("failure", ["", "pytest"])
def test_tests_that_measure_time_run_alone_after_the_others(cli, failure):
    root, run = cli
    timed = root / "tests/test_timed.py"
    timed.write_text("import pytest\n\npytestmark = pytest.mark.tempo\n", encoding="utf-8")
    result, calls = run("backend", failure=failure)
    others = ["tests", "-q", *beside(BACKEND_WORKERS), "-m", "not tempo"]
    alone = ["tests/test_timed.py", "-q", "-m", "tempo"]
    assert result.returncode == (23 if failure else 0), result.stdout + result.stderr
    assert [call["args"] for call in calls] == ([others] if failure else [others, alone])
    if not failure:
        result, calls = run("backend", test_path="tests/test_timed.py")
        assert [call["args"] for call in calls[2:]] == [alone]


def plan_of(**parts):
    """What scripts/check_changed.py writes for dev.ps1 (Plan.as_json)."""
    return {"changed": ["app/x.py"], "backend": {"whole": False, "files": []},
            "frontend": {"whole": False, "files": []}, "build_check": False, "not_started": [], **parts}


def test_windows_plan_installations_are_confined_to_disposable_runners(cli, monkeypatch):
    _, run = cli
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("RUNNER_ENVIRONMENT", "self-hosted")
    result, calls = run("windows-plans")
    assert result.returncode == 1
    assert "disposable GitHub-hosted Windows runner" in result.stdout + result.stderr
    assert not calls


def test_changed_runs_the_selected_tests_like_the_other_targets_do(cli):
    root, run = cli
    (root / "tests/test_other.py").touch()
    browser = ".\\dev.ps1 check browser -TestPath tests/e2e/test_example.py"
    result, calls = run("changed", plan=plan_of(
        backend={"whole": False, "files": ["tests/test_example.py", "tests/test_other.py"]},
        frontend={"whole": False, "files": ["tests/js/example.test.mjs"]}, build_check=True, not_started=[browser]))
    assert result.returncode == 0, result.stdout + result.stderr
    selection, *runners = calls
    assert selection["tool"] == "check_changed" and selection["args"][:3] == ["--base", "origin/main", "--plan"]
    assert not Path(selection["args"][3]).exists()
    assert [(call["tool"], call["args"]) for call in runners] == [
        ("npm", ["test", "--", "tests/js/example.test.mjs"]), ("npm", ["run", "build:check"]),
        ("pytest", ["tests/test_example.py", "tests/test_other.py", "-q", *beside(min(BACKEND_WORKERS, 2))]),
    ]
    assert all(call["cwd"] == str(root) for call in calls)
    assert runners[-1]["env"]["UNIT_TEST_MODE"] == "1"
    assert runners[-1]["env"]["RUN_E2E"] is None and runners[-1]["env"]["E2E_TEST_MODE"] is None
    said = result.stdout.splitlines()
    assert "[changed] the plan of this case" in said
    # Browser tests need the emulator queue: named again after the run, never started.
    assert said[-2:] == [f"[dev] Not started here: {browser}", "[dev] OK: changed"]


def test_changed_runs_whole_suites_when_the_selection_says_so_and_compares_with_another_commit(cli):
    _, run = cli
    result, calls = run("changed", base="HEAD~1", plan=plan_of(
        backend={"whole": True, "files": []}, frontend={"whole": True, "files": []}, build_check=True))
    assert result.returncode == 0, result.stdout + result.stderr
    assert calls[0]["args"][:2] == ["--base", "HEAD~1"]
    assert [(call["tool"], call["args"]) for call in calls[1:]] == [
        ("npm", ["test"]), ("npm", ["run", "build:check"]), ("pytest", ["tests", "-q", *beside(BACKEND_WORKERS)])]


def test_changed_with_nothing_selected_runs_nothing_and_needs_no_node(cli):
    root, run = cli
    (root / "node_modules/vitest/vitest.mjs").unlink()
    result, calls = run("changed", plan=plan_of())
    assert result.returncode == 0, result.stdout + result.stderr
    assert [call["tool"] for call in calls] == ["check_changed"]
    result, calls = run("changed", plan=plan_of(build_check=True))
    assert result.returncode == 1 and "npm ci" in result.stderr


@pytest.mark.parametrize("failure,code,ran", [
    ("check_changed", 2, ["check_changed"]),
    ("npm-test", 23, ["check_changed", "npm"]),
    ("pytest", 23, ["check_changed", "npm", "pytest"]),
])
def test_changed_preserves_failure_and_stops(cli, failure, code, ran):
    _, run = cli
    result, calls = run("changed", failure=failure, plan=plan_of(
        backend={"whole": False, "files": ["tests/test_example.py"]},
        frontend={"whole": False, "files": ["tests/js/example.test.mjs"]}))
    assert result.returncode == code, result.stdout + result.stderr
    assert [call["tool"] for call in calls] == ran
    assert "[dev] OK" not in result.stdout


def test_changed_leaves_the_program_that_needs_a_signature_for_last(cli):
    _, run = cli
    result, calls = run("changed", failure="npm-run", plan=plan_of(
        backend={"whole": False, "files": ["tests/test_example.py"]}, connect=True, not_started=["the browser"]))
    assert result.returncode == 23, result.stdout + result.stderr
    assert [(call["tool"], call["args"]) for call in calls[2:]] == [("npm", ["run", "test:connect"])]
    assert calls[1]["tool"] == "pytest" and "Not started here: the browser" in result.stdout


def test_changed_takes_no_test_path_and_no_path_a_shell_would_read(cli):
    _, run = cli
    result, calls = run("changed", test_path="tests/test_example.py", plan=plan_of())
    assert result.returncode == 1 and "picks the tests itself" in result.stderr
    assert not calls
    result, calls = run("changed", plan=plan_of(frontend={"whole": False, "files": ["tests/js/a.test.mjs&calc"]}))
    assert result.returncode == 1 and "TestPath must use" in result.stderr
    assert [call["tool"] for call in calls] == ["check_changed"]


@pytest.mark.parametrize("failure", ["", "pytest"])
def test_browser_delegates_lifecycle_and_failure_to_firebase(cli, failure):
    _, run = cli
    result, calls = run("browser", failure=failure, test_path="tests/e2e/test_example.py")
    assert result.returncode == (23 if failure else 0), result.stdout + result.stderr
    assert [call["tool"] for call in calls] == [
        "java", "npm", "firebase", "emulator-start", "pytest", "emulator-stop"
    ]
    firebase = calls[2]
    assert firebase["args"] == [
        "emulators:exec", "--only", "firestore", "--project", "demo-consensio-e2e",
        "--config", "firebase.json", "--non-interactive",
        f"{VENV_PYTHON} scripts/emulator_ready.py && {VENV_PYTHON} -m pytest tests/e2e/test_example.py -q",
    ]
    assert calls[4]["env"] == {
        "RUN_E2E": "1", "UNIT_TEST_MODE": None, "E2E_TEST_MODE": "1",
        "FIRESTORE_EMULATOR_HOST": "127.0.0.1:9876", "GOOGLE_APPLICATION_CREDENTIALS": None,
        "GOOGLE_CLOUD_PROJECT": "demo-consensio-e2e", "GCLOUD_PROJECT": "demo-consensio-e2e",
        "FIREBASE_PROJECT_ID": "demo-consensio-e2e",
        "PYTHONUTF8": "1",
    }


@pytest.mark.parametrize('failure', ['', 'node'])
def test_rules_uses_client_runner_with_emulator_lifecycle_and_restores_environment(cli, failure):
    _, run = cli
    result, calls = run('rules', failure=failure)
    assert result.returncode == (23 if failure else 0), result.stdout + result.stderr
    assert [call['tool'] for call in calls] == ['java', 'firebase', 'emulator-start', 'node', 'emulator-stop']
    assert calls[1]['args'][-1] == f'{VENV_PYTHON} scripts/emulator_ready.py && node --test tests/rules/firestore.rules.test.mjs'
    assert calls[3]['args'] == ['--test', 'tests/rules/firestore.rules.test.mjs']
    assert calls[3]['env']['FIREBASE_PROJECT_ID'] == 'demo-consensio-e2e'
    assert calls[3]['env']['GOOGLE_APPLICATION_CREDENTIALS'] is None


def test_browser_rejects_nonlocal_emulator_before_start(cli):
    root, run = cli
    config = root / "firebase.json"
    config.write_text(json.dumps({"emulators": {"firestore": {"host": "example.com", "port": 8085}}}))
    result, calls = run("browser")
    assert result.returncode != 0
    assert "loopback" in result.stderr
    assert not any(call["tool"] == "firebase" for call in calls)


def test_browser_failure_restores_initially_absent_environment_entries(cli):
    _, run = cli
    result, calls = run("browser", failure="pytest", inherited=False)
    assert result.returncode == 23, result.stdout + result.stderr
    assert calls[-1]["tool"] == "emulator-stop"


def _run_announcing_the_queue(argv, tmp_path, env, queued):
    """Run dev.ps1 and call ``queued`` the moment it says it is waiting.

    Its output goes to a file so the wait is visible while the run is still
    blocked in the queue.
    """
    output = tmp_path / "stdout.txt"
    ended = threading.Event()

    def announce():
        while not ended.wait(0.05):
            if "Queued behind" in output.read_text(errors="replace"):
                queued()
                return

    with output.open("w") as stream:
        watcher = threading.Thread(target=announce)
        watcher.start()
        try:
            result = subprocess.run(argv, cwd=tmp_path, env=env, stdout=stream, stderr=subprocess.PIPE,
                                    text=True, timeout=45)
        finally:
            ended.set()
            watcher.join()
    result.stdout = output.read_text(errors="replace")
    return result


def _hold_emulator_queue(shell, tmp_path, *, release):
    """Another session's run: owns the queue for the fixture's port 9876 until
    the waiting run has said so (``queued``). A fixed time would let a slow
    start of dev.ps1 find the queue already free."""
    ready = tmp_path / "queue-held"
    queued = tmp_path / "queue-waited-for"
    released = tmp_path / "queue-released"
    end = (f"Set-Content -LiteralPath '{released}' ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()); "
           "$m.ReleaseMutex()" if release else "exit 0")
    holder = subprocess.Popen([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
        f"$m = New-Object System.Threading.Mutex($false, '{QUEUE_MUTEX}'); $null = $m.WaitOne(); "
        "$owner = Join-Path ([IO.Path]::GetTempPath()) 'consensio-dev-emulator-9876.txt'; "
        "[IO.File]::WriteAllText($owner, 'browser tests/e2e/test_other.py in another checkout'); "
        f"Set-Content -LiteralPath '{ready}' held; $until = (Get-Date).AddSeconds(40); "
        f"while (-not (Test-Path -LiteralPath '{queued}') -and (Get-Date) -lt $until) {{ Start-Sleep -Milliseconds 100 }}; "
        f"{end}"], env={**os.environ, "TMPDIR": str(tmp_path)})
    deadline = time.monotonic() + 30
    while not ready.exists():
        assert holder.poll() is None and time.monotonic() < deadline, "queue holder did not start"
        time.sleep(0.1)
    return holder, queued.touch, released


def test_browser_queues_behind_another_run_and_starts_when_it_ends(cli, tmp_path):
    _, run = cli
    holder, queued, released = _hold_emulator_queue(run.shell, tmp_path, release=True)
    result, calls = run("browser", test_path="tests/e2e/test_example.py", queued=queued)
    holder.wait(timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "Queued behind: browser tests/e2e/test_other.py in another checkout" in result.stdout
    firebase = next(call for call in calls if call["tool"] == "firebase")
    assert firebase["time"] * 1000 >= int(released.read_text(encoding="utf-8-sig").strip())
    assert [call["tool"] for call in calls][-1] == "emulator-stop"


def test_queue_survives_a_run_that_died_without_releasing(cli, tmp_path):
    _, run = cli
    holder, queued, _ = _hold_emulator_queue(run.shell, tmp_path, release=False)
    result, calls = run("rules", queued=queued)
    holder.wait(timeout=30)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "Queued behind" in result.stdout
    assert [call["tool"] for call in calls] == ["java", "firebase", "emulator-start", "node", "emulator-stop"]


@pytest.mark.skipif(WINDOWS, reason="macOS splits global mutexes by TMPDIR")
def test_a_run_outside_the_mutex_namespace_still_owns_the_queue(cli, tmp_path):
    import fcntl

    _, run = cli
    lock = tmp_path / "Library/Caches/consens/check-firebase.lock"
    lock.parent.mkdir(parents=True)
    lock.with_suffix(".lock.txt").write_text("rules in a separate session")
    with lock.open("a") as owner:
        fcntl.flock(owner, fcntl.LOCK_EX)

        result, calls = run("rules", queued=lambda: fcntl.flock(owner, fcntl.LOCK_UN))
    assert result.returncode == 0, result.stdout + result.stderr
    assert "Queued behind: rules in a separate session" in result.stdout
    assert calls[-1]["tool"] == "emulator-stop"
    assert lock.is_file() and not lock.with_suffix(".lock.txt").exists()


def _ticket(tmp_path, name):
    line = tmp_path / ("consens" if WINDOWS else "Library/Caches/consens") / "check-firebase-queue"
    line.mkdir(parents=True, exist_ok=True)
    ticket = line / f"{name:020d}-1.ticket"
    ticket.touch()
    return ticket


@pytest.mark.skipif(WINDOWS, reason="holds the ticket with flock")
def test_a_run_that_joined_earlier_goes_first_even_when_the_port_is_free(cli, tmp_path):
    import fcntl

    _, run = cli
    ticket = _ticket(tmp_path, 1)
    let_go = []
    with ticket.open("a") as earlier:
        fcntl.flock(earlier, fcntl.LOCK_EX)

        def leave():
            let_go.append(time.time())
            ticket.unlink()
            fcntl.flock(earlier, fcntl.LOCK_UN)

        result, calls = run("rules", queued=leave)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "1 earlier run(s) waiting too" in result.stdout
    assert next(call for call in calls if call["tool"] == "firebase")["time"] >= let_go[0]
    assert not list(ticket.parent.iterdir())


def test_a_run_that_was_stopped_while_waiting_holds_up_nobody(cli, tmp_path):
    _, run = cli
    stopped = _ticket(tmp_path, 1)
    os.utime(stopped, (time.time() - 60,) * 2)
    later = _ticket(tmp_path, 10**19)
    result, calls = run("rules")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "Queued behind" not in result.stdout
    assert calls[-1]["tool"] == "emulator-stop"
    assert list(stopped.parent.iterdir()) == [later]


@pytest.mark.parametrize("service", ["firestore", "logging", "hub"])
def test_browser_waits_for_an_emulator_port_held_outside_the_queue(cli, service):
    """The port is freed once the run said it waits (``queued``): a fixed
    time let a slow start of dev.ps1 find it already free."""
    root, run = cli
    closed = []
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        config = root / "firebase.json"
        data = json.loads(config.read_text(encoding="utf-8"))
        data["emulators"][service]["port"] = port
        config.write_text(json.dumps(data), encoding="utf-8")

        def close_once_waited_for():
            closed.append(time.time())
            listener.close()

        result, calls = run("browser", test_path="tests/e2e/test_example.py", queued=close_once_waited_for)
    assert result.returncode == 0, result.stdout + result.stderr
    assert f"port {port} is held by python" in result.stdout.lower()
    firebase = next(call for call in calls if call["tool"] == "firebase")
    assert firebase["time"] >= closed[0]


@pytest.mark.parametrize("target,path", [("backend", "tests/e2e/test_example.py"), ("frontend", "../outside.py")])
def test_rejects_tests_outside_selected_suite(cli, target, path):
    root, run = cli
    (root.parent / "outside.py").touch()
    result, calls = run(target, test_path=path)
    assert result.returncode == 1
    assert not calls


@pytest.mark.parametrize("target", ["backend", "browser"])
def test_venv_on_another_python_version_must_be_rebuilt(cli, target):
    root, run = cli
    (root / ".python-version").write_text("2.7\n", encoding="utf-8")
    result, calls = run(target)
    assert result.returncode == 1
    current = "%d.%d" % sys.version_info[:2]
    assert f"venv uses Python {current}, the project expects 2.7" in result.stderr
    assert "docs/testing.md" in result.stderr
    assert not calls


def test_venv_matching_python_version_passes_with_patch_level(cli):
    root, run = cli
    (root / ".python-version").write_text("%d.%d.99\n" % sys.version_info[:2], encoding="utf-8")
    result, calls = run("backend", test_path="tests/test_example.py")
    assert result.returncode == 0, result.stdout + result.stderr
    assert [call["tool"] for call in calls] == ["pytest"]


@pytest.mark.parametrize("dependency", ["node_modules/vitest/vitest.mjs", "node_modules/esbuild/package.json", VAD_WEIGHTS])
def test_missing_dependencies_have_actionable_error(cli, dependency):
    root, run = cli
    (root / dependency).unlink()
    result, calls = run("frontend")
    assert result.returncode == 1
    assert "npm ci" in result.stderr
    assert not calls

@pytest.mark.parametrize("failure, starts", [("port-taken", 2), ("during-script", 1), ("hub-collision", 2), ("old-log", 1), ("emulator-lost", 2), ("port-taken-often", 4)])
def test_retry_only_when_another_launcher_took_the_port_before_the_tests(cli, failure, starts):
    _, run = cli
    result, calls = run("browser", failure=failure, test_path="tests/e2e/test_example.py")
    assert len([c for c in calls if c["tool"] == "firebase"]) == starts
    assert (result.returncode == 0) == (starts > 1), result.stdout + result.stderr
    assert len([c for c in calls if c["tool"] == "pytest"]) == (1 if starts > 1 else 0)
