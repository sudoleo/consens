"""Where the scheduled tasks' scripts keep their state (scripts/task_state.py)."""
from scripts import task_state


def test_a_worktree_keeps_its_state_in_the_main_folder(tmp_path):
    main, tree = tmp_path / "main", tmp_path / "trees" / "run-1"
    (main / ".git" / "worktrees" / "run-1").mkdir(parents=True)
    tree.mkdir(parents=True)
    (tree / ".git").write_text(f"gitdir: {main / '.git' / 'worktrees' / 'run-1'}\n", encoding="utf-8")
    assert task_state.state_dir("review", main) == task_state.state_dir("review", tree) == main / ".tasks" / "review"


def test_the_state_beside_the_skill_counts_until_a_run_saved_its_own(tmp_path):
    beside = tmp_path / "home" / ".claude" / "scheduled-tasks" / "review" / "state.json"
    beside.parent.mkdir(parents=True)
    beside.write_text('{"last_seen": "before"}', encoding="utf-8")
    path = tmp_path / "main" / ".tasks" / "review" / "state.json"
    assert task_state.load(path, home=tmp_path / "home") == {"last_seen": "before"}
    task_state.save(path, {"last_seen": "now"})
    assert task_state.load(path, home=tmp_path / "home") == {"last_seen": "now"}
    assert "before" in beside.read_text(encoding="utf-8")
    path.write_text("half a fi", encoding="utf-8")
    assert task_state.load(path, home=tmp_path / "home") == {}


def test_no_state_yet_is_an_empty_one(tmp_path):
    assert task_state.load(tmp_path / ".tasks" / "review" / "state.json", home=tmp_path) == {}
