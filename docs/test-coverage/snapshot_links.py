"""Link targets for reports that describe one audited commit.

A file deleted since the audit is linked in that commit on GitHub: the report
stays evidence for what was tested then, and its line numbers stay right.
"""
from functools import lru_cache
from pathlib import Path
import os
import subprocess

ROOT = Path(__file__).resolve().parents[2]
REPOSITORY = 'https://github.com/sudoleo/consens'


@lru_cache(maxsize=None)
def files_at(commit):
    listing = subprocess.check_output(
        ['git', 'ls-tree', '-r', '--name-only', '-z', commit], cwd=ROOT)
    return frozenset(listing.decode('utf-8').split('\0'))


def href(path, start, commit):
    """Relative to the directory `start`, or None if the path never existed."""
    if (ROOT / path).exists():
        return os.path.relpath(ROOT / path, start).replace(os.sep, '/')
    if path in files_at(commit):
        return f'{REPOSITORY}/blob/{commit}/{path}'
    return None
