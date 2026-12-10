"""Who checks the Agent's work: the account setting ``reviewers``.
"always" has the reviewers from the run's start (the one mode,
test_agent_audit), "workspace" from the agent's first step that reaches for
its workspace on, "off" never. Without reviewers no halt and no gate, and the
answer's review ends "off", not "failed"."""
import json

import pytest
from pydantic import BaseModel, ConfigDict

from app.api.routers import agent
from app.services import agent_audit_metrics, agent_memory, prompt_defaults, user_settings
from app.services.agent_audit import AnswerAudit
from app.services.agent_memory import MemorySnapshot
from app.services.agent_plan import PlanTools
from app.services.agent_tools import ReadOnlyTool, ToolRegistry
from test_agent_audit import ANSWER, Audit, audit_loop, round_entries, saved
from test_agent_runs import AUTH, UID, api, store  # noqa: F401  (fixtures)


@pytest.fixture(autouse=True)
def _admin_allowance(monkeypatch):
    from app.services import agent_budget_config
    monkeypatch.setitem(agent_budget_config.DEFAULT_TIER_LIMITS, "pro", 5_000_000)


class PlainArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    step: int = 0


def with_tools(loop, *, workspace=()):
    """``loop`` (with the script's lookup, audit_loop) and a plain tool; the
    names in ``workspace`` count as the workspace's tools (no VM in tests)."""
    plain = ReadOnlyTool("plain", "Look at nothing.", PlainArgs, lambda args, *, cancellation: {"text": "ok"})
    loop.registry = ToolRegistry([*loop.registry.tools.values(), plain], argument_limit=loop.registry.argument_limit)
    loop.workspace_names = frozenset(workspace)
    return loop


def test_the_setting_takes_its_three_values_and_nothing_else():
    assert user_settings.validate_changes({"reviewers": "off"}) == ({"reviewers": "off"}, [])
    assert user_settings.validate_changes({"reviewers": "workspace"}) == ({"reviewers": "workspace"}, [])
    assert user_settings.validate_changes({"reviewers": None}) == ({"reviewers": None}, [])
    assert user_settings.validate_changes({"reviewers": "never"}) == ({}, ["reviewers"])
    assert user_settings.sanitize_settings({"reviewers": "sometimes", "claim_counts": True}) == {"claim_counts": True}


@pytest.mark.parametrize("setting", ["off", "workspace"])
def test_without_reviewers_the_answer_stands_unreviewed_and_nobody_follows(store, setting):
    script = Audit()
    loop = audit_loop(store, script, reviewers=setting)
    events = list(loop.run())
    turn = saved(store, loop)
    review = turn["agent_review"]
    assert turn["status"] == "completed" and turn["consensus"] == ANSWER
    # Nobody was asked, nobody failed: "off", with the setting that said so.
    assert review["status"] == "off" and review["audit"]["reviewers"] == []
    assert review["audit"]["setting"] == setting and "issues" not in review["audit"]
    assert script.rounds == {} and not loop.comparison.auditor.sessions
    # No "Reviewing the answer…" for an answer nobody reviews.
    assert not any(event.get("type") == "answer_check" for event in events)
    # The agent knows, in its own words.
    system = loop.messages[0]["content"]
    assert prompt_defaults.AGENT_REVIEW_FACTS[setting] in system
    assert prompt_defaults.AGENT_REVIEW_FACTS["always"] not in system


def test_in_the_workspace_only_the_reviewers_start_with_its_first_step_and_read_from_the_start(store):
    # Step 0 looks at something else, step 1 reaches for the workspace, step 2 answers.
    script = Audit(tool_steps=2, step_tools={0: "plain"})
    loop = with_tools(audit_loop(store, script, reviewers="workspace"), workspace={"lookup"})
    list(loop.run())
    review = saved(store, loop)["agent_review"]
    assert review["status"] == "succeeded" and review["audit"]["setting"] == "workspace"
    assert [r["provider"] for r in review["audit"]["reviewers"]] == ["anthropic", "openai"]
    # Their first round began at the workspace's step, with the work before it.
    assert script.rounds["anthropic"][0] == "live" and script.rounds["anthropic"][-1] == "final"
    first = next(m for m in script.prompts["openai"] if m["role"] == "user")
    entries, _ = round_entries(first)
    # The work before the workspace is theirs too; the workspace's own result comes in a later round.
    assert any(entry["kind"] == "tool" and entry.get("name") == "plain" for entry in entries)
    assert not any(entry["kind"] == "tool" and entry.get("name") == "lookup" for entry in entries)


def test_the_answer_check_is_off_also_when_the_run_ends_before_the_review(store):
    script = Audit()
    loop = audit_loop(store, script, reviewers="off")
    tools = loop.comparison
    # The answer was fixed, then the run broke off before its review.
    tools.text = ANSWER
    tools.versions.append({"id": 1, "text": ANSWER, "hash": "h", "status": "required", "comparison_ids": []})
    assert tools.auditor.close() is True
    assert tools.review["status"] == "off"


def test_an_always_review_without_reviewers_still_fails(store):
    """The setting is the only reason for "off": reviewers that never started
    under "always" are a failure."""
    script = Audit()
    loop = audit_loop(store, script)
    audit = AnswerAudit(loop.comparison)
    assert not audit.unreviewed
    off = AnswerAudit(loop.comparison, setting="off")
    assert off.unreviewed and off.snapshot()["setting"] == "off"
    assert "setting" not in audit.snapshot()


@pytest.mark.parametrize("setting", ["always", "workspace", "off"])
def test_the_plan_says_who_checks_and_memory_is_the_same_for_every_setting(setting):
    """Memory is the same for every setting: no change waits for anyone."""
    writable = MemorySnapshot(available=True, enabled=True, auto=True)
    assert agent_memory.orchestrator_prompt(writable).endswith(agent_memory.AUDIT_MEMORY_WRITE_PROMPT)
    description = PlanTools(reviewed=setting != "off").tools()[0].description
    assert ("the reviewers see" in description) is (setting != "off")


def test_the_route_runs_a_message_with_the_setting_its_page_sent(api):
    client, store, calls = api
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    payload = {"chat_id": chat_id, "question": "Hi", "client_request_id": "off-1", "bookmark_id": "bm_off",
               "reviewers": "off"}
    response = client.post("/agent", json=payload, headers=AUTH)
    assert response.status_code == 200 and "event: final" in response.text, response.text
    turn = next(t for t in store.list_turns(UID, chat_id)["turns"] if t["question"] == "Hi")
    saved_turn = store.get_turn(UID, chat_id, turn["id"])
    assert saved_turn["agent_settings"]["reviewers"] == "off"
    assert saved_turn["agent_review"]["status"] == "off" and not calls.reviews
    assert prompt_defaults.AGENT_REVIEW_FACTS["off"] in calls[0]["messages"][0]["content"]
    # A page from before the setting sends none: the reviewers follow ("always").
    old = {**payload, "client_request_id": "old-1", "question": "Again"}
    old.pop("reviewers")
    assert client.post("/agent", json=old, headers=AUTH).status_code == 200
    again = next(t for t in store.list_turns(UID, chat_id)["turns"] if t["question"] == "Again")
    assert store.get_turn(UID, chat_id, again["id"])["agent_settings"]["reviewers"] == "always"
    assert calls.reviews
    # Not part of the request's identity: the replay recovers whatever it sends now.
    replay = client.post("/agent", json={**payload, "reviewers": "always"}, headers=AUTH)
    assert replay.status_code == 200 and replay.json()["response"] == "A helpful answer"
    assert client.post("/agent", json={**payload, "reviewers": "never"}, headers=AUTH).status_code == 422


def test_a_message_without_a_chosen_reviewer_runs_unchecked_whatever_the_setting(api):
    """"No cross-check" in the composer: the message goes, nobody reviews it,
    and compare_models has nobody to ask."""
    client, store, calls = api
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    payload = {"chat_id": chat_id, "question": "Hi", "client_request_id": "none-1", "bookmark_id": "bm_none",
               "comparison_models": {}, "reviewers": "always", "findings_to_agent": True}
    response = client.post("/agent", json=payload, headers=AUTH)
    assert response.status_code == 200 and "event: final" in response.text, response.text
    turn = next(t for t in store.list_turns(UID, chat_id)["turns"] if t["question"] == "Hi")
    saved_turn = store.get_turn(UID, chat_id, turn["id"])
    settings = saved_turn["agent_settings"]
    assert settings["reviewers"] == "off" and settings["comparison_models"] == {}
    assert "findings_to_agent" not in settings
    assert saved_turn["agent_review"]["status"] == "off" and not calls.reviews
    assert prompt_defaults.AGENT_REVIEW_FACTS["off"] in calls[0]["messages"][0]["content"]
    names = {tool.get("function", {}).get("name") for tool in calls[0]["tools"] or []}
    assert "compare_models" not in names
    # The replay is the same request: an empty choice is its identity, not the default preset.
    replay = client.post("/agent", json=payload, headers=AUTH)
    assert replay.status_code == 200 and replay.json()["response"] == "A helpful answer"


def test_the_daily_counters_count_the_setting():
    counters = agent_audit_metrics.turn_counters({"status": "completed"},
                                                 {"review_setting": "off", "reviewers": 0})
    assert counters["review_setting"] == {"off": 1}


def test_the_agent_cannot_switch_off_its_own_reviewers():
    from app.services import agent_settings
    assert "reviewers" not in {entry[0] for entry in agent_settings.DISPLAY.values()}
    assert "whether reviewers check your work" in agent_settings.ELSEWHERE


# --- The user's own words to the reviewers (account setting reviewer_instructions) ---

INSTRUCTIONS = "Check every figure against a primary source. Mark {advice} that only holds in the US."


def test_the_setting_keeps_trimmed_text_up_to_its_limit():
    limit = user_settings.MAX_REVIEWER_INSTRUCTIONS_CHARS
    assert user_settings.validate_changes({"reviewer_instructions": f"  {INSTRUCTIONS}\n"}) == (
        {"reviewer_instructions": INSTRUCTIONS}, [])
    assert user_settings.validate_changes({"reviewer_instructions": "x" * limit})[1] == []
    # Empty is none, like never having written any.
    assert user_settings.validate_changes({"reviewer_instructions": "  \n "}) == ({"reviewer_instructions": None}, [])
    assert user_settings.validate_changes({"reviewer_instructions": "x" * (limit + 1)}) == ({}, ["reviewer_instructions"])
    assert user_settings.validate_changes({"reviewer_instructions": "half \ud83d"}) == ({}, ["reviewer_instructions"])
    assert user_settings.sanitize_settings({"reviewer_instructions": 7, "reviewers": "off"}) == {"reviewers": "off"}


def test_without_instructions_the_reviewers_prompt_is_the_apps_alone():
    from app.services.agent_audit import REVIEW_PROMPT_REPLY, review_system_prompt
    plain = review_system_prompt("UTC", own_search=True)
    assert "<user_instructions>" not in plain and "The user wrote these instructions" not in plain
    assert review_system_prompt("UTC", own_search=True, instructions=None) == plain
    assert review_system_prompt("UTC", own_search=True, instructions="") == plain
    # The reply's shape is the prompt's last word, braces unescaped.
    assert plain.endswith(REVIEW_PROMPT_REPLY) and '{"marks": [{"quote"' in REVIEW_PROMPT_REPLY


def test_the_users_instructions_stand_in_front_of_the_replys_shape_word_for_word():
    from app.services.agent_audit import REVIEW_PROMPT_REPLY, review_system_prompt
    plain = review_system_prompt("UTC", own_search=True)
    prompt = review_system_prompt("UTC", own_search=True, instructions=INSTRUCTIONS)
    # Braces in the user's words are words, no placeholders.
    block = f"<user_instructions>\n{INSTRUCTIONS}\n</user_instructions>"
    assert block in prompt and prompt.endswith("\n\n" + REVIEW_PROMPT_REPLY)
    # Everything the app says stays, in its order: the instructions only add.
    head, reply = plain[:-len(REVIEW_PROMPT_REPLY)], plain[-len(REVIEW_PROMPT_REPLY):]
    assert prompt.startswith(head) and reply == REVIEW_PROMPT_REPLY
    assert prompt.index(block) > len(head) - 2
    # They are the user's word on what to mark, never on what the app reads.
    assert "How a mark, a halt and your reply are built stays as described here." in prompt
    assert "The agent does not see them." in prompt


def test_every_reviewer_reads_the_instructions_and_the_agent_never_does(store):
    script = Audit()
    loop = audit_loop(store, script, reviewer_instructions=INSTRUCTIONS)
    list(loop.run())
    review = saved(store, loop)["agent_review"]
    assert review["status"] == "succeeded" and review["audit"]["instructed"] is True
    for provider in ("anthropic", "openai"):
        system = script.prompts[provider][0]
        assert system["role"] == "system" and INSTRUCTIONS in system["content"]
    # Not in the agent's prompt or messages, not in what the turn keeps.
    assert all(INSTRUCTIONS not in json.dumps(message, default=str) for message in loop.messages)
    assert INSTRUCTIONS not in json.dumps(saved(store, loop), default=str)
    assert agent_audit_metrics.capture(loop)["instructed"] is True


def test_a_review_without_instructions_says_nothing_of_them(store):
    script = Audit()
    loop = audit_loop(store, script)
    list(loop.run())
    assert "instructed" not in saved(store, loop)["agent_review"]["audit"]
    assert "<user_instructions>" not in script.prompts["openai"][0]["content"]
    assert "instructed" not in agent_audit_metrics.capture(loop)


def test_without_reviewers_nobody_reads_the_instructions(store):
    script = Audit()
    loop = audit_loop(store, script, reviewers="off", reviewer_instructions=INSTRUCTIONS)
    list(loop.run())
    assert loop.comparison.auditor.instructions is None
    assert "instructed" not in saved(store, loop)["agent_review"]["audit"]


def test_the_route_gives_the_instructions_its_page_sent_to_the_reviewers_alone(api):
    client, store, calls = api
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    payload = {"chat_id": chat_id, "question": "Hi", "client_request_id": "own-1", "bookmark_id": "bm_own",
               "reviewer_instructions": f"  {INSTRUCTIONS}  "}
    response = client.post("/agent", json=payload, headers=AUTH)
    assert response.status_code == 200 and "event: final" in response.text, response.text
    assert calls.reviews and all(INSTRUCTIONS in call["messages"][0]["content"] for call in calls.reviews)
    assert all(INSTRUCTIONS not in json.dumps(call["messages"], default=str) for call in calls)
    turn = next(t for t in store.list_turns(UID, chat_id)["turns"] if t["question"] == "Hi")
    saved_turn = store.get_turn(UID, chat_id, turn["id"])
    assert saved_turn["agent_review"]["audit"]["instructed"] is True
    assert INSTRUCTIONS not in json.dumps(saved_turn, default=str)
    # No part of the request's identity: the replay recovers after the words changed.
    replay = client.post("/agent", json={**payload, "reviewer_instructions": "Other words."}, headers=AUTH)
    assert replay.status_code == 200 and replay.json()["response"] == "A helpful answer"
    too_long = "x" * (user_settings.MAX_REVIEWER_INSTRUCTIONS_CHARS + 1)
    assert client.post("/agent", json={**payload, "reviewer_instructions": too_long}, headers=AUTH).status_code == 422
    # Reviewers off: the words go to nobody.
    before = len(calls.reviews)
    off = {**payload, "client_request_id": "own-2", "question": "Again", "reviewers": "off"}
    assert client.post("/agent", json=off, headers=AUTH).status_code == 200
    assert len(calls.reviews) == before
    assert all(INSTRUCTIONS not in json.dumps(call["messages"], default=str) for call in calls)


def test_a_watch_run_reads_the_instructions_with_the_other_review_settings(store):
    from app.services import agent_watches
    store.db.collection("users").document(UID).collection("settings").document("app").set(
        {"values": {"reviewers": "workspace", "reviewer_instructions": INSTRUCTIONS}, "revision": 1,
         "field_revisions": {"reviewers": 1, "reviewer_instructions": 1}})
    assert agent_watches._review_settings(UID, store.db) == ("workspace", True, INSTRUCTIONS)


def test_the_daily_counters_count_instructed_turns_without_their_words():
    counters = agent_audit_metrics.turn_counters({"status": "completed"},
                                                 {"review_setting": "always", "reviewers": 2, "instructed": True})
    assert counters["reviewer_instructions"] == {"turns": 1}
    plain = agent_audit_metrics.turn_counters({"status": "completed"}, {"review_setting": "always", "reviewers": 2})
    assert "reviewer_instructions" not in plain


def test_the_agent_knows_of_the_instructions_but_neither_reads_nor_changes_them(store):
    from app.services import agent_settings
    from app.services.agent_settings import SettingsTools
    assert "reviewer_instructions" not in {entry[0] for entry in agent_settings.DISPLAY.values()}
    assert "the user's instructions for them" in agent_settings.ELSEWHERE
    loop = audit_loop(store, Audit(), reviewer_instructions=INSTRUCTIONS)
    about = SettingsTools(loop)._about()
    assert about["reviewer_instructions"] == "written for this message"
    assert "Instructions for the reviewers" in about["reviewers"] and "you never see them" in about["reviewers"]
    assert INSTRUCTIONS not in json.dumps(about)
    assert SettingsTools(audit_loop(store, Audit()))._about()["reviewer_instructions"] == "none in this message"
