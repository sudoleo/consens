"""Which test files a CI job runs (tests/conftest.py, TEST_SHARD=<shard>/<count>).

The CI runs the backend and the browser suite in several jobs beside each
other (tests.yml). Every job collects the same files and works out the same
split by itself, by the seconds each file takes.

fixtures/file_seconds.json holds those of the files that are slower than their number
of tests suggests. It only balances the jobs: a new or renamed file runs all
the same, counted by its tests. When the jobs of a suite drift apart, take
the reports of a green run and write it anew:

  gh run download <run> --dir <folder>
  python tests/shards.py <folder>/**/backend.xml <folder>/**/browser.xml
"""
from __future__ import annotations

from collections import Counter
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

SECONDS = Path(__file__).parent / "fixtures" / "file_seconds.json"
BROWSER = "tests/e2e/"
# What a test takes on a runner of the CI, on average.
PER_TEST = {True: 2.5, False: 0.05}
# Files that differ by less from their estimate are not worth a line.
WORTH_KNOWING = {True: 20, False: 3}


def parse_shard(value: str) -> tuple[int, int]:
    """``"2/3"`` is the second of three shards, counted from 1."""
    index, separator, count = value.partition("/")
    if not (separator and index.isdigit() and count.isdigit()) or not 1 <= int(index) <= int(count):
        raise ValueError(f"TEST_SHARD={value!r}: expected <shard>/<count>, e.g. 1/2")
    return int(index), int(count)


def estimate(path: str, tests: int) -> float:
    return tests * PER_TEST[path.startswith(BROWSER)]


def weights(tests_per_file: dict[str, int]) -> dict[str, float]:
    known = json.loads(SECONDS.read_text(encoding="utf-8"))
    return {path: known.get(path, estimate(path, tests)) for path, tests in tests_per_file.items()}


def files_of_shard(weight_of_file: dict[str, float], index: int, count: int) -> set[str]:
    """A file stays whole on one shard, for its module fixtures and its order.
    The heaviest files go first, each to the shard with the least to do yet."""
    load = [0.0] * count
    mine = set()
    for path, weight in sorted(weight_of_file.items(), key=lambda entry: (-entry[1], entry[0])):
        target = min(range(count), key=lambda shard: (load[shard], shard))
        load[target] += weight
        if target == index - 1:
            mine.add(path)
    return mine


def measured(reports: list[Path]) -> dict[str, int]:
    """The files of JUnit reports whose seconds say more than their number of tests."""
    seconds, tests = Counter(), Counter()
    for report in reports:
        for case in ET.parse(report).iter("testcase"):
            # tests.test_a.TestClass or tests.e2e.test_a
            parts = case.get("classname", "").split(".")
            module = next((number for number, part in enumerate(parts) if part.startswith("test_")), None)
            if module is not None:
                path = "/".join(parts[:module + 1]) + ".py"
                seconds[path] += float(case.get("time") or 0)
                tests[path] += 1
    return {path: round(took) for path, took in sorted(seconds.items())
            if abs(took - estimate(path, tests[path])) >= WORTH_KNOWING[path.startswith(BROWSER)]}


if __name__ == "__main__":
    SECONDS.write_text(json.dumps(measured([Path(name) for name in sys.argv[1:]]), indent=2) + "\n", encoding="utf-8")
