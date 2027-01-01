"""The program on the user's computer names its chats by the rules of consens.

`tests/fixtures/connect_titles.json` holds the words of `chat_titles` and what
it makes of the same replies; tests/connect/naming.test.mjs holds
`connect/naming.mjs` to it. After a wanted change here:
CONNECT_TITLES_WRITE=1 pytest tests/test_connect_naming.py, then bring
connect/naming.mjs along.
"""
import json
import os
from pathlib import Path

from app.services import chat_titles

FIXTURE = Path(__file__).parent / "fixtures" / "connect_titles.json"
QUESTION = "Unser Haus ist von 1978. Schafft eine Wärmepumpe das mit den alten Heizkörpern?"
TITLES = [
    '  "Heat pump for a 1978 house."  ', "**Wärmepumpe im Altbau**", "„Wärmepumpe im Altbau“", "Line\nbreaks\tand  spaces", "Zero\u200bwidth \u0007bell",
    "Cafe\u0301 in Paris", "- Reise nach Lissabon:", "Was kostet das?!", "Très bien 😀", "Very " * 13 + "long", "Wort " * 12, "ab", "?", "", "x" * 90 + " y", QUESTION * 2,
]
TOPICS = ["„Wärmepumpe“", "Tax return 2026.", "KI", "Zero\u200bwidth", "a b c", "a b c d", "x" * 24, "x" * 25, "😀" * 24, "?", "", None, 7, ["x"]]


def test_the_fixture_still_shows_how_the_server_names_a_chat():
    keys = {"OpenRouter": "key"}

    def named(**reply):
        return chat_titles.generate_names(QUESTION, query_fn=lambda *_args, **_kwargs: json.dumps(reply), api_keys=keys)

    current = {
        "system": chat_titles.TITLE_SYSTEM,
        "question": QUESTION,
        "prompt": chat_titles.TITLE_PROMPT.format(question=QUESTION),
        "cases": [{"title": title, "named": named(title=title)[0]} for title in TITLES],
        "topics": [{"topic": topic, "named": named(title="Heat pump", topic=topic)[1]} for topic in TOPICS],
    }
    if os.environ.get("CONNECT_TITLES_WRITE"):
        FIXTURE.write_text(json.dumps(current, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == current
