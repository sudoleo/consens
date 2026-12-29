"""GET /bookmarks/{id}/markdown (chat_export.py): the whole chat as one
Markdown document. No model calls."""
from datetime import datetime, timezone
import json
from pathlib import Path
from zoneinfo import ZoneInfo

from app.services import chat_export
from test_agent_runs import UID as OWNER, store  # noqa: F401  (fixture)
from test_chat_branches import answered
from test_chat_history import FakeChatDatabase
from test_chat_projects import AUTH, _client

UID = "uid-1"
AT = datetime(2026, 12, 20, 13, 5, tzinfo=timezone.utc)
SOURCES = [{"id": "S1", "title": "Rail [timetable]", "url": "https://rail.example/a_(b)"},
           {"id": "S2", "title": "City guide", "url": "https://city.example/"}]


def _entry(database, chat_id=None, **fields):
    database.documents[("users", UID, "bookmarks", "b1")] = {
        "query": "Newest question", "title": "Trip to Rome", "timestamp": AT,
        **({"chat_id": chat_id} if chat_id else {}), **fields}


def _markdown(database, bookmark_id="b1", *, zone=None, language="en", uid=UID):
    client, patches = _client(database, uid)
    with patches[0], patches[1]:
        return client.get(f"/bookmarks/{bookmark_id}/markdown", params={"zone": zone} if zone else {},
                          headers={**AUTH, "Accept-Language": language})


def test_a_chat_reads_as_questions_answers_and_linked_sources():
    text = chat_export.document("Trip to *Rome*", [{
        "question": "Which train?", "created_at": AT, "completed_at": AT.replace(minute=6),
        "consensus": "The night train [S1, S2].\n\n![Map](picture:p1)\n\nNot `[S1]` and [S9].\n\n```\n[S1]\n```",
        "consensus_model": "openai/gpt-6-luna", "agent_settings": {"label": "GPT-6 Luna"},
        "sources": SOURCES, "attachments": [{"name": "plan_a.pdf"}],
        "agent_review": {"reviews": [{"text": "A reviewer's note"}]},
    }, {"question": "And back?", "consensus": "", "created_at": AT}], zone=ZoneInfo("Europe/Berlin"))

    assert text == """# Trip to \\*Rome\\*

## Question

*2026-12-20 14:05*

Which train?

- plan\\_a.pdf

## Answer

*GPT-6 Luna · 2026-12-20 14:06*

The night train [S1](https://rail.example/a_%28b%29) [S2](https://city.example/).

Not `[S1]` and [S9].

```
[S1]
```

### Sources

- S1: [Rail \\[timetable\\]](https://rail.example/a_%28b%29)
- S2: [City guide](https://city.example/)

## Question

*2026-12-20 14:05*

And back?
"""


def test_a_chat_on_the_readers_computer_is_written_alike():
    """The browser writes that file (connect-export.js); its test compares
    the same turns with the same text."""
    fixtures = Path(__file__).parent / "fixtures"
    chat = json.loads((fixtures / "chat_export.json").read_text(encoding="utf-8"))
    turns = [{**turn, **{name: datetime.fromisoformat(turn[name]) for name in ("created_at", "completed_at")
                         if name in turn}} for turn in chat["turns"]]
    assert chat_export.document(chat["title"], turns) == (fixtures / "chat_export.md").read_text(encoding="utf-8")


def test_every_page_of_a_long_chat_is_in_it_but_not_the_running_message(store, monkeypatch):  # noqa: F811
    chat_id = store.create_chat(OWNER, execution_mode="agent")["id"]
    monkeypatch.setenv("CHAT_CURSOR_SECRET", "a-secret-for-this-test")
    monkeypatch.setattr(chat_export, "TURN_PAGE_SIZE_MAX", 2)
    for number in range(5):
        answered(store, chat_id, f"Question {number}", f"Answer {number}",
                 agent_activity={"steps": ["a step"]}, sources=[])
    answered(store, chat_id, "Still going", "Half an ans", status="pending")
    turns = chat_export.load_turns(store, OWNER, chat_id)
    assert [turn["question"] for turn in turns] == [f"Question {number}" for number in range(5)]
    assert [turn["consensus"] for turn in turns] == [f"Answer {number}" for number in range(5)]
    # The work of a turn is not even read.
    assert all("agent_activity" not in turn for turn in turns)


def test_export_includes_read_additions_apart_from_the_quoted_passage_and_steps(store):  # noqa: F811
    chat_id = store.create_chat(OWNER, execution_mode="agent")["id"]
    answered(store, chat_id, "Plan it\n\nQuoted from the previous answer:\n“Train”", "Done",
             agent_user_notes=["Friday only", "Under €600"], agent_activity=[
                 {"from_user": True, "text": "Friday only"}, {"kind": "tool", "text": "Look up prices"}])
    answered(store, chat_id, "What time?", "10 am")
    turns = chat_export.load_turns(store, OWNER, chat_id)
    assert all("agent_activity" not in turn for turn in turns)
    text = chat_export.document("Trip", turns)
    assert "> Train\n\nFriday only\n\nUnder €600\n\n## Answer" in text
    assert text.count("Friday only") == text.count("What time?") == 1
    assert "Look up prices" not in text


def test_the_file_comes_in_the_readers_language_and_time_and_only_to_its_owner():
    database = FakeChatDatabase()
    _entry(database, responses={"consensus": "Take the train."}, consensus_model="OpenAI")

    english = _markdown(database)
    german = _markdown(database, zone="Europe/Berlin", language="de")

    assert english.status_code == 200, english.text
    assert english.headers["content-type"] == "text/markdown; charset=utf-8"
    assert english.text.startswith("# Trip to Rome\n\n## Question\n\n*2026-12-20 13:05*\n\nNewest question\n\n## Answer\n")
    assert "## Frage\n\n*2026-12-20 14:05*" in german.text and "## Antwort\n" in german.text
    assert _markdown(database, zone="Nowhere/At-All").status_code == 200
    assert _markdown(database, "gone").status_code == 404
    assert _markdown(database, uid="uid-2").status_code == 404


def test_a_comparison_without_an_answer_of_its_own_gives_each_models():
    database = FakeChatDatabase()
    _entry(database, responses={"OpenAI": "Take the train.", "Mistral": "Fly."}, model_labels={"OpenAI": "GPT-6 Luna"})
    text = _markdown(database).text
    assert "## GPT-6 Luna\n\nTake the train." in text and "## Mistral\n\nFly." in text and "## Answer" not in text
