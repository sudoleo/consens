"""The figures of the handbook, each read from the constant that enforces it.

A text of ``app/handbook`` names a figure as ``{{ max_chats }}``. Nothing here
is written down a second time: a limit that changes changes in the handbook,
and one that disappears breaks the tests instead of living on in a sentence.
What the page or the program on the user's computer enforces is read from the
source of either (``_source``), which is part of the same deploy.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
_PLAIN = re.compile(r"[\d_ .*()+]+")


@lru_cache(maxsize=None)
def _source(path: str, name: str) -> float:
    """A number a script keeps in ``const NAME = …``. Only sums and products of
    plain numbers count, and other such constants of the same file."""
    text = (ROOT / path).read_text(encoding="utf-8")
    found = re.search(rf"^\s*(?:export )?const {re.escape(name)} = ([^;,]+?)\s*[;,]", text, re.M)
    if not found:
        raise LookupError(f"{path} has no constant {name}")
    value = re.sub(r"\b[A-Z][A-Z_]*\b", lambda one: str(_source(path, one[0])), found[1])
    if not _PLAIN.fullmatch(value):
        raise LookupError(f"{name} in {path} is no plain number")
    return eval(value.replace("_", ""), {"__builtins__": {}})  # noqa: S307 - digits and operators only (_PLAIN)


def _grouped(value: float) -> str:
    return f"{int(value):,}" if value == int(value) else f"{value:g}"


def _mb(value: float) -> str:
    """Our limits say MB for both 1000² and 1024², and so do the app's messages."""
    size = value / (1024 * 1024) if value % 1024 == 0 else value / 1_000_000
    return _grouped(size)


def _intervals(tier: str) -> str:
    from app.services import agent_watches
    words = {"hourly": "every hour", "every_6_hours": "every 6 hours", "daily": "daily",
             "weekdays": "Monday to Friday", "weekly": "weekly", "monthly": "monthly"}
    return ", ".join(words[name] for name in agent_watches.allowed_intervals(tier))


@lru_cache(maxsize=1)
def _fixed() -> dict[str, str]:
    """What only a deploy changes."""
    from app.core import config as cfg
    from app.services import (agent_delegation, agent_files, agent_images, agent_memory, agent_questions,
                              agent_vm_time, agent_watches, agent_workspace, chat_projects, chat_store,
                              connect_devices, dictation, live_board, mcp_connections, memory_connections, memory_import,
                              persistence_guard, push_devices, saved_prompts, share_snapshots, sign_in_links,
                              telegram_watch, user_settings)
    from app.services.llm.attachments import MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES
    connect, page = "connect/", "static/js/"
    hours = lambda delta: _grouped(delta.total_seconds() / 3600)
    return {name: value if isinstance(value, str) else _grouped(value) for name, value in {
        # Chats
        "max_chats": chat_store.MAX_CHATS_PER_OWNER,
        "max_turns": chat_store.MAX_TURNS_PER_CHAT,
        "max_prompts": saved_prompts.MAX_PROMPTS,
        "prompt_chars": saved_prompts.MAX_TEXT_CHARS,
        "search_chars": _source(page + "chat-search.js", "MIN_CHARS"),
        "question_chars": cfg.get_consensus_question_char_limit(),
        "login_link_hours": hours(sign_in_links.LINK_LIFETIME),
        "feedback_per_day": persistence_guard.MAX_FEEDBACK_PER_UTC_DAY,
        "active_runs": _source(page + "run-registry.js", "MAX_ACTIVE_RUNS"),
        # Projects
        "max_projects": chat_projects.MAX_PROJECTS,
        "project_name_chars": chat_projects.MAX_NAME_CHARS,
        "project_instruction_chars": chat_projects.MAX_INSTRUCTIONS_CHARS,
        "project_plan_chats": chat_projects.MAX_PLAN_CHATS,
        # Files
        "files_per_message": MAX_ATTACHMENTS,
        "compare_file_mb": _mb(MAX_ATTACHMENT_TOTAL_BYTES),
        "file_mb": _mb(_source(page + "attachments.js", "ATTACH_MAX_BYTES")),
        "picture_mb": _mb(_source(page + "attachments.js", "IMAGE_MAX_INPUT_BYTES")),
        "free_files": agent_files.UPLOAD_QUOTAS["free"][0],
        "free_files_mb": _mb(agent_files.UPLOAD_QUOTAS["free"][1]),
        "paid_files": agent_files.UPLOAD_QUOTAS["pro"][0],
        "paid_files_mb": _mb(agent_files.UPLOAD_QUOTAS["pro"][1]),
        "file_days": agent_files.RETENTION_DAYS,
        "pictures_per_message": agent_images.IMAGES_PER_MESSAGE,
        # Reviewers and holds
        "reviewer_instruction_chars": user_settings.MAX_REVIEWER_INSTRUCTIONS_CHARS,
        "hold_minutes": agent_delegation.HOLD_TIMEOUT_SECONDS / 60,
        "open_questions": agent_questions.MOST_OPEN,
        # Memory
        "max_memories": agent_memory.MAX_ITEMS,
        "memory_chars": agent_memory.MAX_ITEM_CHARS,
        "memory_changes": agent_memory.CHANGE_LOG_LIMIT,
        "memory_undo_days": agent_memory.CHANGE_RETENTION_DAYS,
        "import_chars": memory_import.MAX_IMPORT_CHARS,
        "import_previews": memory_import.DAILY_PREVIEWS,
        "memory_apps": memory_connections.MAX_CONNECTIONS,
        # Watches
        "task_min_chars": agent_watches.TASK_MIN_CHARS,
        "task_chars": agent_watches.TASK_MAX_CHARS,
        "goal_chars": agent_watches.GOAL_MAX_CHARS,
        "watch_late_hours": hours(agent_watches.LATE_AFTER),
        "telegram_minutes": telegram_watch.LINK_TTL_MINUTES,
        # Sharing
        "shares_per_day": share_snapshots.SHARE_DAILY_LIMIT,
        "shared_pictures": share_snapshots._MAX_PICTURES,
        # Workspace
        "vm_minutes": agent_vm_time.BASE_DAILY_SECONDS / 60,
        "vm_pro_hours": agent_vm_time.PRO_DAILY_SECONDS / 3600,
        "vm_restore_days": agent_workspace.RESTORE_DAYS,
        # Speaking and notifications
        "dictation_seconds": dictation.MAX_SECONDS,
        "dictation_minutes": dictation.ACCOUNT_SECONDS / 60,
        "push_devices": push_devices.MAX_DEVICES,
        "display_minutes": live_board.KEPT_SECONDS / 60,
        "mcp_servers": int(re.search(r"\d+", mcp_connections.LIMIT)[0]),
        "calendars": _source(page + "agent-google.js", "MAX_CALENDARS"),
        # Own plans: what the server allows
        "computers": connect_devices.MAX_DEVICES,
        "pairing_minutes": connect_devices.PAIRING_TTL.total_seconds() / 60,
        # Own plans: what the program on the computer allows
        "devices": _source(connect + "access.mjs", "DEVICES"),
        "devices_waiting": _source(connect + "access.mjs", "WAITING"),
        "helpers_most": _source(connect + "helpers.mjs", "MOST_WANTED"),
        "helpers": _source(connect + "helpers.mjs", "MOST_HELPERS"),
        "several": _source(connect + "several.mjs", "MOST_ANSWERS"),
        "project_chat_starts": _source(connect + "coordinate.mjs", "MOST_STARTED"),
        "project_chat_wakes": _source(connect + "coordinate.mjs", "MOST_WOKEN"),
        "copies": _source(connect + "projects.mjs", "MOST_TWINS"),
        "copy_files": _source(connect + "project.mjs", "MAX_FILES"),
        "planned": _source(connect + "planned.mjs", "MOST_PLANNED"),
        "ask_minutes": _source(connect + "holds.mjs", "HOLD_SECONDS") / 60,
        "projects_per_chat": _source(connect + "running.mjs", "MOST_PER_CHAT"),
        "projects_running": _source(connect + "running.mjs", "MOST"),
        "project_hours": _source(connect + "running.mjs", "UNSEEN") / 3_600_000,
        "project_battery_minutes": _source(connect + "running.mjs", "UNSEEN_ON_BATTERY") / 60_000,
        "fix_tries": _source(connect + "check_fixer.mjs", "MOST_TRIES"),
        "plan_file_mb": _mb(_source(connect + "workspace.mjs", "MAX_FILE")),
        "later_hours": _source(connect + "later.mjs", "WAITS") / 3_600_000,
        "later_rounds": _source(connect + "later.mjs", "ROUNDS"),
        "browser_tabs": _source(connect + "page.mjs", "MOST_WINDOWS"),
        "undo_mb": _mb(_source(connect + "kept.mjs", "MOST")),
    }.items()}


def figures() -> dict[str, str]:
    """Every figure by its name. Those the operator can change are read anew."""
    from app.core import config as cfg
    from app.core.entitlements import TIERS
    from app.services import agent_budget_config, agent_watches
    return {
        **_fixed(),
        **{f"watches_{tier}": _grouped(cfg.get_agent_watch_active_limit(tier)) for tier in TIERS},
        **{f"once_{tier}": _grouped(cfg.get_agent_watch_once_limit(tier)) for tier in TIERS},
        **{f"intervals_{tier}": _intervals(tier) for tier in TIERS},
        "compare_words": _grouped(cfg.get_word_limit("free")),
        "compare_most": _grouped(cfg.MAX_RUN_FAMILIES),
        **multiples(agent_budget_config.DEFAULT_TIER_LIMITS),
    }


def multiples(limits: dict) -> dict[str, str]:
    """How the tiers' daily allowances relate. Never an amount: people see shares."""
    return {f"allowance_{tier}": f"{limits[tier] / limits['free']:g}" for tier in ("plus", "pro")}
