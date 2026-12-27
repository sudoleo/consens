"""Where the scripts of the scheduled tasks keep how far they got.

It lies in the project's main folder, not beside the task's SKILL.md: a task
that consens runs may write in its project folder only, and a run in a worktree
has to find what the last one left.
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main_checkout(root: Path = ROOT) -> Path:
    """The folder of the repository itself, also from one of its worktrees."""
    git = root / ".git"
    if not git.is_file():
        return root
    # "gitdir: <main>/.git/worktrees/<name>"
    pointed = Path(git.read_text(encoding="utf-8").partition("gitdir:")[2].strip())
    return pointed.parents[2] if pointed.parent.name == "worktrees" else root


def state_dir(task: str, root: Path = ROOT) -> Path:
    return main_checkout(root) / ".tasks" / task


def load(path: Path, home: Path | None = None) -> dict:
    """The state in ``path``. Until a run saved one there, the one beside the task's SKILL.md counts."""
    beside = (home or Path.home()) / ".claude" / "scheduled-tasks" / path.parent.name / path.name
    for place in (path, beside):
        try:
            return json.loads(place.read_text(encoding="utf-8"))
        except FileNotFoundError:
            continue
        except (OSError, ValueError):
            return {}
    return {}


def save(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
