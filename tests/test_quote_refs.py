"""Which part of an answer belongs to which quoted passage (app/services/quote_refs.py)."""
import json
from pathlib import Path

import pytest

from app.services import chat_export, chat_inbox, quote_refs
from app.services.notification_markdown import _tree
from app.services.public_markdown import markdown_to_plaintext

SHARED = json.loads((Path(__file__).parent / "fixtures" / "quote_refs.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("question, has", SHARED["numbered"])
def test_only_several_passages_are_numbered(question, has):
    assert quote_refs.numbered(question) is has


@pytest.mark.parametrize("text, bare", SHARED["strip"])
def test_a_mark_goes_and_the_words_stay(text, bare):
    assert quote_refs.strip(text) == bare


def test_nothing_that_shows_an_answer_elsewhere_has_the_marks():
    answer = "↳ [1] The line stays.\n\n2. ↳ [2] **Later** it comes."
    assert "↳" not in markdown_to_plaintext(answer)
    assert "↳" not in chat_export._answer(answer, [])
    assert chat_inbox.gist(answer) == "The line stays."

    def words(node):
        return "".join(child if isinstance(child, str) else words(child) for child in node.children)
    assert "↳" not in words(_tree(answer, [], []))


def test_the_model_reads_the_same_words_on_both_ways():
    connect = (Path(__file__).parents[1] / "connect" / "quote_refs.mjs").read_text(encoding="utf-8")
    ways = quote_refs.NOTE.replace("the user's message", "this message").replace("shows the user", "shows the person")
    assert ways in connect
