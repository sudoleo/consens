"""The plans people can bring along stand in one list per part: the server, the
program on the computer and the page. All of them have to mean the same ones."""
import re
from pathlib import Path

import pytest

from app.core import config as cfg
from app.services import connect_access, share_snapshots

ROOT = Path(__file__).resolve().parents[1]
FAMILIES = {name: plan.family for name, plan in connect_access.PLANS.items()}


def test_every_plan_belongs_to_a_known_family():
    assert set(FAMILIES.values()) <= set(cfg.PROVIDERS) and len(set(FAMILIES.values())) == len(FAMILIES)
    assert len({plan.switch for plan in connect_access.PLANS.values()}) == len(FAMILIES)
    assert share_snapshots.PLANS == {"claude": "Anthropic", "chatgpt": "OpenAI", "gemini": "Gemini"}


@pytest.mark.parametrize("file, listed, plan, family", [
    ("connect/providers/catalog.mjs", r"^export const CATALOG = \{\n(.*?)^\};", r"^  (\w+): ", r'\bmaker: \{ provider: "(\w+)"'),
    ("static/js/connect.js", r"^  const PROVIDERS = Object\.freeze\(\{\n(.*?)^  \}\);", r"^    (\w+): ", r'\bfamily: "(\w+)"'),
])
def test_the_program_and_the_page_know_the_same_plans(file, listed, plan, family):
    text = re.search(listed, (ROOT / file).read_text(encoding="utf-8"), re.S | re.M).group(1)
    # In the same order: it is the one in which people see them.
    assert re.findall(plan, text, re.M) == list(FAMILIES)
    assert re.findall(family, text) == list(FAMILIES.values())


@pytest.mark.parametrize("providers, word", [
    ((), ""), (("claude",), "claude"), (("chatgpt",), "chatgpt"), (("claude", "chatgpt"), "both"),
    # Whole sentences stand behind these words, and there are none for another one.
    (("another",), ""), (("claude", "another"), "claude"), (("claude", "chatgpt", "another"), "both"),
])
def test_both_are_claude_and_chatgpt(providers, word):
    assert connect_access.named(providers) == word


def test_which_plans_there_are_stands_in_one_place():
    pair = re.compile(r"""claude\|chatgpt|(["'])claude\1(?:, *|: [^{}]*?)(["'])chatgpt\2""")
    found = {path.relative_to(ROOT).as_posix(): len(pair.findall(path.read_text(encoding="utf-8"))) for path in (ROOT / "app").rglob("*.py")}
    # The list itself, `named` with the words it gives, and the two mails: their sentences are about these two.
    assert {file: count for file, count in found.items() if count} == {"app/services/connect_access.py": 3, "app/services/mailer.py": 2}
