"""What a public page keeps of an address (app/services/link_credentials.py):
no sign-in details, wherever they stand in it; the rest as it was.

The browser draws the preview by the same rule (static/js/link-credentials.js);
both read tests/fixtures/link_credentials.json.
"""
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest

from app.services import link_credentials, share_snapshots

ROOT = Path(__file__).resolve().parents[1]
CASES = json.loads((ROOT / "tests/fixtures/link_credentials.json").read_text(encoding="utf-8"))
SIGN_IN = "https://app.example/cb#access_token=abc123"


@pytest.mark.parametrize("given, kept", CASES["texts"])
def test_a_text_keeps_everything_but_sign_in_details(given, kept):
    assert link_credentials.strip(given) == kept
    assert link_credentials.strip(kept) == kept


@pytest.mark.parametrize("given, kept", CASES["addresses"])
def test_an_address_keeps_what_everybody_may_open(given, kept):
    assert link_credentials.strip_address(given) == kept


def test_browser_and_server_know_the_same_signs():
    script = (ROOT / "static/js/link-credentials.js").read_text(encoding="utf-8")
    listed = dict(re.findall(r"^\s+(\w+): String\.raw`(.*)`,$", script, re.M))
    assert listed == link_credentials.SIGNS


@pytest.mark.parametrize("text", ["#" * 100_000, "[" * 100_000, "](" * 50_000, "a://" * 25_000, "%23" * 33_000, "#a=" * 33_000,
                                  "[a](" + "(" * 90_000, "#" + "aB1" * 33_000, "://" + "@" * 90_000, "x@" * 50_000, ")" * 90_000 + "x", "#a:~:" * 20_000, "](<" * 33_000, "http://a" + ")" * 90_000 + "x"])
def test_a_long_text_is_read_at_once(text):
    start = time.perf_counter()
    link_credentials.strip(text)
    assert time.perf_counter() - start < 2


def turn(**fields):
    return {"execution_mode": "agent", "status": "completed", "question": f"Is {SIGN_IN} right?",
            "consensus": f"[Sign in]({SIGN_IN}) [S1]", "sources": [{"id": "S1", "title": f"At {SIGN_IN}", "url": SIGN_IN}], **fields}


def test_an_answer_of_consens_goes_out_without_them():
    payload = share_snapshots.build_agent_pending_result("u", turn())
    assert payload["question"] == "Is https://app.example/cb#… right?"
    assert payload["consensus_md"] == "Sign in … [S1]"
    assert [(row["id"], row["title"], row["url"]) for row in payload["sources"]] == [("S1", "At https://app.example/cb#…", "https://app.example/cb")]


def test_differences_and_notes_go_out_without_them():
    differences = {"differences": [{"claim": SIGN_IN, "positions": [{"stance": SIGN_IN, "models": ["OpenAI"], "quote": SIGN_IN}]}]}
    payload = share_snapshots.build_pending_result("u", "Q?", "A.", differences, SIGN_IN, [], [], {}, "")
    assert "abc123" not in str(payload)
    notes = share_snapshots.sanitize_review_notes({"reviewers": [{"provider": "OpenAI"}], "notes": [
        {"sentence": SIGN_IN, "items": [{"provider": "OpenAI", "kind": "wrong", "note": SIGN_IN, "source": SIGN_IN}]}]})
    assert "abc123" not in str(notes)
    assert notes["notes"][0]["items"][0]["source"] == "https://app.example/cb"


def test_a_stored_page_and_a_watch_version_are_served_without_them():
    stored = {"question": SIGN_IN, "consensus_md": f"[Sign in]({SIGN_IN})", "differences_text": SIGN_IN, "sources": [{"id": "S1", "title": "T", "url": SIGN_IN}],
              "created_at": datetime(2026, 12, 1, tzinfo=timezone.utc), "ts": datetime(2026, 12, 1, tzinfo=timezone.utc), "change_summary": SIGN_IN}
    page, version = share_snapshots.public_share_payload(stored), share_snapshots._watch_version_payload("r1", stored)
    assert "abc123" not in str(page) + str(version)
    assert page["sources"][0]["url"] == version["sources"][0]["url"] == "https://app.example/cb"
    assert version["ts"] == stored["ts"]


def test_the_address_of_a_page_has_none():
    _, document = share_snapshots.build_share_for_watch_query("u", f"What is at {SIGN_IN}?")
    assert "abc123" not in str({key: document[key] for key in ("slug", "question")})
