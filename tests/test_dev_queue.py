"""The line browser and rules runs wait in (dev.ps1), with several real runs at
once, and the end of a run that nobody can end any more (scripts/emulator_guard.py).

Folder, ports and tools are those of the fixture in test_dev_cli.py: nothing
here reaches the real line or starts a browser."""

import json
import os
from pathlib import Path
import signal
import subprocess
import threading
import time

import pytest

from tests.test_dev_cli import WINDOWS, _ticket, cli, pytestmark  # noqa: F401  (fixture and skip)

RUNS = 6


def until(condition, what, seconds=40):
    deadline = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < deadline, what
        time.sleep(0.05)


def alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


class Line:
    def __init__(self, root, run, tmp_path):
        self.root, self.shell, self.tmp = root, run.shell, tmp_path
        self.home = tmp_path / ("consens" if WINDOWS else "Library/Caches/consens")
        self.folder = self.home / "check-firebase-queue"
        self.folder.mkdir(parents=True, exist_ok=True)
        self.runs = []

    def start(self, target="rules", **env):
        temp = self.tmp / f"temp{len(self.runs)}"  # Each chat has its own.
        temp.mkdir()
        output = self.tmp / f"out{len(self.runs)}.txt"
        environment = {**os.environ, "LOCALAPPDATA" if WINDOWS else "HOME": str(self.tmp), "TMPDIR": str(temp),
                       "TEMP": str(temp), "TMP": str(temp), "JAVA_HOME": "", "DEV_LOG": str(temp / "calls.jsonl"),
                       "PATH": str(self.root / "tools") + os.pathsep + os.environ["PATH"], **env}
        environment.pop("E2E_PROGRESS_LOG", None)
        with output.open("w") as stream:
            process = subprocess.Popen([self.shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                                        str(self.root / "dev.ps1"), "check", target], cwd=self.root, env=environment,
                                       stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
        process.output = lambda: output.read_text(errors="replace")
        process.log = temp / "calls.jsonl"
        self.runs.append(process)
        return process

    def occupy(self):
        """The place is taken, like by a run in progress."""
        held = (self.home / "check-firebase.lock").open("a")
        if not WINDOWS:
            import fcntl

            fcntl.flock(held, fcntl.LOCK_EX)
        (self.home / "check-firebase.lock.txt").write_text(
            f"browser {'tests/e2e/test_a.py ' * 40}in /somewhere (PID {os.getpid()}, since 12:34)", encoding="utf-8")
        return held

    def tickets(self):
        return {int(path.stem.split("-")[1]): path for path in self.folder.glob("*.ticket")}


@pytest.fixture
def line(cli, tmp_path):  # noqa: F811
    root, run = cli
    line = Line(root, run, tmp_path)
    yield line
    for process in line.runs:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)


def test_many_runs_keep_their_places_whatever_happens_to_the_files(line):
    """All at once: files left by stopped runs, which everybody clears away in
    the same moment, looks from others at files that only just appeared, a
    run killed while it waits and a file that disappears."""
    left = [_ticket(line.tmp, number) for number in range(1, 30)]
    for ticket in left:
        os.utime(ticket, (time.time() - 60,) * 2)
    over = threading.Event()

    def look():
        import fcntl

        while not over.wait(0.0005):
            for ticket in line.tickets().values():
                try:
                    with ticket.open("a") as file:
                        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        time.sleep(0.002)
                except OSError:
                    pass

    looking = threading.Thread(target=look)
    with line.occupy():
        if not WINDOWS:
            looking.start()
        for _ in range(RUNS):
            line.start(DEV_HOLD="0.1")
        try:
            until(lambda: len(line.tickets()) == RUNS and all("Queued behind" in run.output() for run in line.runs)
                  or any(run.poll() is not None for run in line.runs), "not all runs are waiting")
        finally:
            over.set()
            if looking.ident:
                looking.join()
        assert [run.poll() for run in line.runs] == [None] * RUNS, [run.output() for run in line.runs]
        tickets = line.tickets()
        assert set(tickets) == {run.pid for run in line.runs}
        places = sorted(line.runs, key=lambda run: tickets[run.pid].name)
        killed = places.pop(1)
        killed.kill()
        killed.wait(timeout=10)
        if not WINDOWS:  # There the lock protects the file from being deleted.
            tickets[places[2].pid].unlink()
            until(tickets[places[2].pid].exists, "the file did not come back")
        until(lambda: not tickets[killed.pid].exists(), "the killed run is still in line")
    for run in places:
        assert run.wait(timeout=40) == 0, run.output()
    began = [next(call["time"] for call in map(json.loads, run.log.read_text().splitlines()) if call["tool"] == "firebase")
             for run in places]
    assert began == sorted(began)
    assert not list(line.folder.iterdir())
    # Who runs, since when and how many are before: once, not once per look.
    for place, run in enumerate(places):
        said = [row for row in run.output().splitlines() if "Queued behind" in row]
        assert "since 12:34)" in said[0] and len(said[0]) < 450 and len(said) <= 3, said


def test_a_file_left_by_a_process_that_lives_on_holds_up_nobody_and_is_never_deleted(line):
    """A number that was given out again, and a shell that stays open."""
    now = time.time_ns() // 100 + 621355968000000000
    shell = line.folder / f"{now:020d}-{os.getpid()}.ticket"
    again = line.folder / f"{1:020d}-{os.getpid()}.ticket"
    for ticket in (shell, again):
        ticket.touch()
        os.utime(ticket, (time.time() - 600,) * 2)
    run = line.start()
    assert run.wait(timeout=40) == 0, run.output()
    assert shell.exists() and not again.exists()
    assert "Queued behind" not in run.output()


def _impatient(line, seconds):
    script = line.root / "dev.ps1"
    text = script.read_text(encoding="utf-8")
    assert text.count("$stallMinutes = 20\n") == 1
    script.write_text(text.replace("$stallMinutes = 20\n", f"$stallMinutes = {seconds / 60:.4f}\n"), encoding="utf-8")


def test_a_run_whose_tests_stand_still_makes_room(line):
    _impatient(line, 2)
    run = line.start("browser", DEV_FAIL="stall")
    assert run.wait(timeout=40) == 1
    assert "no test began or ended for" in run.output()
    assert "Still running: tests/e2e/measure_x.py::test_0" in run.output()
    after = line.start()
    assert after.wait(timeout=40) == 0, after.output()


def test_a_run_whose_tests_go_on_is_never_ended_however_long_it_takes(line):
    _impatient(line, 2)
    run = line.start("browser", DEV_FAIL="slow")  # Four seconds, a test every half.
    assert run.wait(timeout=40) == 0, run.output()


@pytest.mark.skipif(WINDOWS, reason="process groups")
def test_a_killed_run_leaves_no_emulator_behind(line):
    run = line.start("browser", DEV_FAIL="killed")
    emulator = line.root / "emulator.pid"
    until(lambda: emulator.exists() and emulator.read_text(), "the emulator did not start")
    pid = int(emulator.read_text())
    time.sleep(3)  # The guard looks every two seconds.
    os.killpg(run.pid, signal.SIGKILL)
    run.wait(timeout=10)
    until(lambda: not alive(pid), "the emulator still holds the port", seconds=15)
