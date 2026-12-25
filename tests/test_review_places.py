"""The server counts a review's open notes as the page does.

tests/js/review-places.test.mjs runs the same cases through agent-review.js.
"""

import json
from pathlib import Path

import pytest

from app.services.review_places import places_of

CASES = json.loads((Path(__file__).parent / "fixtures" / "review_places.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_the_places_of_a_review(case):
    places = places_of(case["audit"])
    work = sum(place["work"] for place in places)
    assert (len(places), len(places) - work, work) == (case["open"], case["answer"], case["work"])


@pytest.mark.parametrize("audit", [None, {}, {"claims": None, "feedback": []}, {"claims": ["x", {"dissent": "x"}]}])
def test_an_odd_record_has_no_places(audit):
    assert places_of(audit) == []


def test_a_mark_over_two_sentences_keeps_both_and_stands_once():
    note = {"model": "OpenAI", "kind": "wrong", "note": "Neither holds.", "mark": 7}
    place, = places_of({"claims": [{"anchor": "First.", "dissent": [note]}, {"anchor": "Second.", "dissent": [note]}]})
    assert [claim["anchor"] for claim in place["claims"]] == ["First.", "Second."]
    assert place["items"] == [note]
