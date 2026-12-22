"""Who may use the own Claude and ChatGPT plans (docs/connect.md).

One main switch and one per provider, the narrower one counts. Every route,
every connecting computer and every message asks here: a provider can be
closed for everyone within a minute without touching the other one.
"""

from __future__ import annotations

import os

from app.core.security import is_connect_tester, is_user_admin

PROVIDERS = ("claude", "chatgpt")
MAIN_SWITCH = "CONNECT_ACCESS"
PROVIDER_SWITCHES = {"claude": "CONNECT_CLAUDE", "chatgpt": "CONNECT_CHATGPT"}
# Each level opens what the one before it opens. "testers" adds the accounts the
# operator unlocked one by one (account_tier.set_connect_tester).
_LEVELS = ("off", "admin", "testers", "all")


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
    levels = {provider: _LEVELS[min(main, _level(name))] for provider, name in PROVIDER_SWITCHES.items()}
    asked = set(levels.values())
    admin = bool(is_user_admin(uid) if is_admin is None and asked & {"admin", "testers"} else is_admin)
    opened = {"all"} | ({"admin", "testers"} if admin
                        else {"testers"} if "testers" in asked and is_connect_tester(uid) else set())
    return tuple(provider for provider in PROVIDERS if levels[provider] in opened)


def reads_account() -> bool:
    """Whether ``open_providers`` looks at the account now, which may read the
    database. Without it the answer is safe to ask for on the event loop."""
    main = _level(MAIN_SWITCH)
    return any(_LEVELS[min(main, _level(name))] in {"admin", "testers"} for name in PROVIDER_SWITCHES.values())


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
