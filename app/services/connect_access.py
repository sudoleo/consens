"""Which plans of their own people can use, and who may (docs/connect.md).

One main switch and one per provider, the narrower one counts. Every route,
every connecting computer and every message asks here: a provider can be
closed for everyone within a minute without touching the other one.
"""

from __future__ import annotations

import os
import re
from typing import NamedTuple
from urllib.parse import urlsplit

from app.core.security import is_connect_tester, is_user_admin


class Plan(NamedTuple):
    switch: str
    # Whose models answer, by the key in config.PROVIDERS.
    family: str
    # What an empty switch says. "off" keeps a plan that nobody has opened yet
    # from making every other one depend on whether the role can be read.
    unset: str = "admin"
    # The widest level its switch can set. Below "all" while no public page
    # (help, privacy, terms) speaks of the plan.
    most: str = "all"


# In the order in which every list shows them. The program on the computer and
# the page have the same ones, each with what it needs to know of them
# (connect/providers/catalog.mjs, static/js/connect.js; tests/test_connect_plans.py).
PLANS = {
    "claude": Plan("CONNECT_CLAUDE", "anthropic"),
    "chatgpt": Plan("CONNECT_CHATGPT", "openai"),
    "gemini": Plan("CONNECT_GEMINI", "gemini", unset="off", most="testers"),
}
PROVIDERS = tuple(PLANS)
# One of them as a group of a regular expression.
ONE_OF_THEM = f"({'|'.join(PROVIDERS)})"
MAIN_SWITCH = "CONNECT_ACCESS"
CLOUD_SWITCH = "CONNECT_CLOUD"
CHECK_SWITCH = "CONNECT_CHECK_OFF"
CHECK_SOURCES = ("other", "same", "consens")
# What one of the user's plans reads as a reviewer, beyond the answer itself:
# the work once it is done, or along with it.
CHECK_DEPTHS = ("work", "along")
# Each level opens what the one before it opens. "testers" adds the accounts the
# operator unlocked one by one (account_tier.set_connect_tester).
_LEVELS = ("off", "admin", "testers", "all")


def _level(name: str, unset: str = "admin") -> int:
    value = os.environ.get(name, "").strip().lower() or unset
    # A misspelt value must never open anything.
    return _LEVELS.index(value) if value in _LEVELS else 0


def _level_of(provider: str) -> int:
    """The narrower of the main switch and the plan's own."""
    plan = PLANS[provider]
    return min(_level(MAIN_SWITCH), _level(plan.switch, plan.unset), _LEVELS.index(plan.most))


def open_providers(uid: str, *, is_admin: bool | None = None) -> tuple[str, ...]:
    """The providers this account may use now. ``is_admin`` where the caller
    knows the role already. Raises TierStatusUnavailable when only the role
    decides and it cannot be read."""
    if not uid:
        return ()
    levels = {provider: _LEVELS[_level_of(provider)] for provider in PROVIDERS}
    asked = set(levels.values())
    admin = bool(is_user_admin(uid) if is_admin is None and asked & {"admin", "testers"} else is_admin)
    opened = {"all"} | ({"admin", "testers"} if admin
                        else {"testers"} if "testers" in asked and is_connect_tester(uid) else set())
    return tuple(provider for provider in PROVIDERS if levels[provider] in opened)


def cloud_open(uid: str) -> bool:
    """Whether the AI of a chat on this account's own computer may give the
    cloud computer an order. Its own switch: the workspace stays open to the
    account either way. Raises TierStatusUnavailable like ``open_providers``."""
    level = _LEVELS[_level(CLOUD_SWITCH)]
    if not uid or level == "off":
        return False
    return level == "all" or is_user_admin(uid) or (level == "testers" and is_connect_tester(uid))


def reads_account() -> bool:
    """Whether ``open_providers`` looks at the account now, which may read the
    database. Without it the answer is safe to ask for on the event loop."""
    return any(_LEVELS[_level_of(provider)] in {"admin", "testers"} for provider in PROVIDERS)


def open_to_everyone(provider: str) -> bool:
    """Whether public pages may speak of this plan. Reads the switches alone,
    no account and no database."""
    return _level_of(provider) == _LEVELS.index("all")


def public_plans() -> str:
    """Whose plans public pages speak of: "both", "claude", "chatgpt" or "".
    One word, because every page has a whole sentence for each of them."""
    return named(tuple(provider for provider in PROVIDERS if open_to_everyone(provider)))


def named(providers: tuple[str, ...]) -> str:
    """Only Claude and ChatGPT have sentences behind their words. Any other word
    would be read as ChatGPT by the pages, so another plan has none."""
    spoken = [provider for provider in ("claude", "chatgpt") if provider in providers]
    return "both" if len(spoken) == 2 else "".join(spoken)


def automatic_checks(providers: tuple[str, ...]) -> dict[str, list[str]]:
    """Which reviewers may check by themselves, per answering provider: another
    plan, the same one, consens' models. ``CONNECT_CHECK_OFF`` closes
    some; the click on an answer's button is never closed here."""
    closed = _closed_checks()
    if closed is None:
        return {provider: [] for provider in providers}
    return {provider: [source for source in CHECK_SOURCES
                       if not closed & {provider, f"{provider}:{source}"} and (source != "other" or len(providers) > 1)]
            for provider in providers}


def check_depths() -> list[str]:
    """How far the user's own plans may look when they check. ``work`` in
    ``CONNECT_CHECK_OFF`` closes the reading along as well, which sees no less."""
    closed = _closed_checks()
    if closed is None or "work" in closed:
        return []
    return [depth for depth in CHECK_DEPTHS if depth not in closed]


def _closed_checks() -> set[str] | None:
    """The words of the switch. None closes everything: a misspelt word must
    never leave open what was to be closed."""
    closed = {word.strip() for word in os.environ.get(CHECK_SWITCH, "").lower().split(",") if word.strip()}
    known = {f"{provider}:{source}" for provider in PROVIDERS for source in CHECK_SOURCES}
    return None if closed - known - set(PROVIDERS) - set(CHECK_DEPTHS) else closed


def app_downloads() -> dict[str, str]:
    """Where the program is offered as an app, per system. Without an address
    a computer connects with the line for the terminal, and the public pages
    say so. A wrong address counts as none: people install what they find there."""
    found = {}
    for system in ("mac", "mac_intel", "windows"):
        url = os.environ.get(f"CONNECT_APP_{system.upper()}_URL", "").strip()
        try:
            parts = urlsplit(url)
        except ValueError:
            continue
        if parts.scheme == "https" and parts.hostname and "@" not in parts.netloc and not re.search(r"\s", url):
            found[system] = url
    # The one for Intel stands below the button of the other and nowhere else.
    if "mac" not in found:
        found.pop("mac_intel", None)
    return found


def enabled(uid: str) -> bool:
    return bool(open_providers(uid))
