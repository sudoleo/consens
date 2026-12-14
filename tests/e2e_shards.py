"""Which browser test files a CI shard runs (tests/e2e/conftest.py, E2E_SHARD).

The browser suite outgrew one job's time limit, so the CI runs it in
parallel jobs (tests.yml, browser-and-rules). Every job collects the same
files and works out the same split by itself: there is no list to maintain.
"""
from __future__ import annotations


def parse_shard(value: str) -> tuple[int, int]:
    """``"2/3"`` is the second of three shards, counted from 1."""
    index, separator, count = value.partition("/")
    if not (separator and index.isdigit() and count.isdigit()) or not 1 <= int(index) <= int(count):
        raise ValueError(f"E2E_SHARD={value!r}: expected <shard>/<count>, e.g. 1/2")
    return int(index), int(count)


def files_of_shard(tests_per_file: dict[str, int], index: int, count: int) -> set[str]:
    """A file stays whole on one shard, for its module fixtures and its order.
    The largest files go first, each to the shard with the fewest tests yet,
    so the shards end up with about as many tests."""
    load = [0] * count
    mine = set()
    for path, tests in sorted(tests_per_file.items(), key=lambda entry: (-entry[1], entry[0])):
        target = min(range(count), key=lambda shard: (load[shard], shard))
        load[target] += tests
        if target == index - 1:
            mine.add(path)
    return mine
