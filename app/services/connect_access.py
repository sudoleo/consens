"""Who may use the own Claude and ChatGPT plans (docs/connect.md).

One main switch and one per provider, the narrower one counts. Every route,
every connecting computer and every message asks here: a provider can be
closed for everyone within a minute without touching the other one.
"""

from __future__ import annotations

import os

from app.core.security import is_user_admin

PROVIDERS = ("claude", "chatgpt")
MAIN_SWITCH = "CONNECT_ACCESS"
PROVIDER_SWITCHES = {"claude": "CONNECT_CLAUDE", "chatgpt": "CONNECT_CHATGPT"}
_LEVELS = ("off", "admin", "all")


def _level(name: str) -> int:
    value = os.environ.get(name, "").strip().lower()
    if not value:
        return _LEVELS.index("admin")
    # A misspelt value must never open anything.
    return _LEVELS.index(value) if value in _LEVELS else 0


def open_providers(uid: str, *, is_admin: bool | None = None) -> tuple[str, ...]:
    """The providers this account may use now. ``is_admin`` where the caller
    knows the role already. Raises TierStatusUnavailable when only the role
    decides and it cannot be read."""
    if not uid:
        return ()
    main = _level(MAIN_SWITCH)
    levels = {provider: min(main, _level(name)) for provider, name in PROVIDER_SWITCHES.items()}
    admin = is_admin
    if admin is None:
        admin = "admin" in {_LEVELS[level] for level in levels.values()} and is_user_admin(uid)
    return tuple(provider for provider in PROVIDERS
                 if _LEVELS[levels[provider]] == "all" or (_LEVELS[levels[provider]] == "admin" and admin))


def open_to_everyone(provider: str) -> bool:
    """Whether public pages may speak of this plan. Reads the switches alone,
    no account and no database."""
    return min(_level(MAIN_SWITCH), _level(PROVIDER_SWITCHES[provider])) == _LEVELS.index("all")


def public_plans() -> str:
    """Whose plans public pages speak of: "both", "claude", "chatgpt" or "".
    One word, because every page has a whole sentence for each of them."""
    return named(tuple(provider for provider in PROVIDERS if open_to_everyone(provider)))


def named(providers: tuple[str, ...]) -> str:
    return "both" if len(providers) > 1 else "".join(providers)


def enabled(uid: str) -> bool:
    return bool(open_providers(uid))
