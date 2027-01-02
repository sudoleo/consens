"""Account settings: stored per account, written only through the PATCH route.

The browser half (static/js/user-settings.js) has its own tests in
tests/js/user-settings.test.mjs.
"""

from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import chat as chat_router
from app.api.routers import users as users_router
from app.core.rate_limit import api_uid_limiter, limiter
from app.services import persistence_guard, user_settings
from app.services.account_deletion import FirestoreAccountDeletion
from app.services.user_settings import AccountSettings, FirestoreUserSettingsRepository, UserSettings
from test_chat_history import FakeChatDatabase


UID = "settings-user"
AUTH = {"Authorization": "Bearer token"}
SETTINGS_PATH = ("users", UID, "settings", "app")


# --- Schema -------------------------------------------------------------------


def test_sanitize_keeps_valid_fields_and_drops_each_invalid_one_alone():
    stored = {
        "run_mode": "bogus",
        # Settings the app no longer has (the source check, the Agent's own
        # settings from before its one mode).
        "check_sources": True,
        "agent_model": {"model_id": "openai/gpt-6-luna", "reasoning_effort": "low"},
        "agent_preferences": {"depth": "quick", "quorum": None},
        "compare_models": {"OpenAI": {"enabled": False}, "Gemini": {}, "<script>": {"enabled": True}},
        "system_prompt": "  Answer in German.  ",
        "claim_counts": True,
        # Off is a choice of its own, not an unchosen value.
        "letter_animations": False,
        "stream_animation": False,
        "raw_display": True,
        "watch_emails": False,
        "unknown": 1,
    }
    assert user_settings.sanitize_settings(stored) == {
        "agent_model": {"model_id": "openai/gpt-6-luna", "reasoning_effort": "low"},
        "system_prompt": "Answer in German.",
        "claim_counts": True,
        "letter_animations": False,
        "stream_animation": False,
        "raw_display": True,
        "watch_emails": False,
    }
    assert user_settings.sanitize_settings(None) == {}
    assert user_settings.sanitize_settings(["run_mode"]) == {}


def test_sanitize_drops_settings_that_hold_only_unchosen_parts():
    assert user_settings.sanitize_settings({
        "compare_models": {"OpenAI": {}},
        "system_prompt": "   ",
    }) == {}


def test_changes_are_checked_setting_by_setting():
    changes, rejected = user_settings.validate_changes({
        "run_mode": None,
        "agreement_display": "off",
        # An empty prompt is the app default, the same as no prompt at all.
        "system_prompt": " ",
        "claim_counts": "yes",
        "theme": "dark",
        "agent_model": {"model_id": "gpt-6-luna"},
    })
    assert changes == {
        "run_mode": None,
        "agreement_display": "off",
        "system_prompt": None,
        "agent_model": {"model_id": "gpt-6-luna", "reasoning_effort": "default"},
    }
    assert rejected == ["claim_counts", "theme"]


def test_review_notice_is_confirmed_separately_from_a_completed_check():
    for key in ("plan_check_explained", "plan_check_confirmed", "plan_check_read"):
        assert user_settings.validate_changes({key: True}) == ({key: True}, [])


def test_confirmed_tasks_are_a_short_list_of_their_ids():
    one, hundred = "f" * 32, ",".join(f"{number:032x}" for number in range(100))
    for value in (one, f"{one},{'e' * 32}", hundred):
        assert user_settings.validate_changes({"plan_check_tasks": value}) == ({"plan_check_tasks": value}, [])
        assert user_settings.sanitize_settings({"plan_check_tasks": value}) == {"plan_check_tasks": value}
    for value in (True, [one], f"{one},", "F" * 32, "f" * 31, f"{hundred},{one}", f"{one}\n"):
        assert user_settings.validate_changes({"plan_check_tasks": value}) == ({}, ["plan_check_tasks"])


def test_the_way_to_an_own_plan_is_kept_in_whole_days():
    way = {"plan_offer": {"days": 2, "last": "2026-12-22"}, "plan_wish": {"day": "2026-12-22"},
           "plan_hint_hidden": True, "plan_welcomed": True}
    kept = {**way, "plan_wish": {"day": "2026-12-22", "opened": False}}
    assert user_settings.validate_changes(way) == (kept, [])
    assert user_settings.sanitize_settings(kept) == kept
    for name, value in (("plan_offer", {"days": 0, "last": "2026-12-22"}),
                        ("plan_offer", {"days": 4, "last": "2026-12-22"}),
                        ("plan_offer", {"days": 1}),
                        ("plan_offer", {"days": 1, "last": "2026-02-30"}),
                        ("plan_wish", {"day": "20261222"}),
                        ("plan_wish", {"day": "2026-W52-2"}),
                        ("plan_wish", "2026-12-22"),
                        ("plan_hint_hidden", "yes"),
                        ("plan_welcomed", "yes")):
        assert user_settings.validate_changes({name: value}) == ({}, [name])


def test_every_saved_prompt_fits_a_run_behind_the_date_line():
    longest_date_line = "Today is Wednesday, 2026-10-12. "
    assert len(longest_date_line) <= user_settings.SYSTEM_PROMPT_DATE_LINE_RESERVE
    saved = "\u20ac" * (user_settings.MAX_SYSTEM_PROMPT_BYTES // 3)  # 3 UTF-8 bytes each
    assert user_settings.validate_changes({"system_prompt": saved})[0] == {"system_prompt": saved}
    assert chat_router.validate_client_system_prompt(longest_date_line + saved)
    saved = "x" * user_settings.MAX_SYSTEM_PROMPT_CHARS
    assert chat_router.validate_client_system_prompt(longest_date_line + saved)


# --- Repository ---------------------------------------------------------------


@pytest.fixture
def database():
    return FakeChatDatabase()


@pytest.fixture
def repository(database):
    return FirestoreUserSettingsRepository(database)


def test_an_account_without_settings_reads_empty_with_revision_zero(repository):
    assert repository.get(UID) == ({}, 0, {})


def test_update_changes_only_the_named_settings_and_notes_when(repository, database):
    now = datetime(2026, 10, 12, tzinfo=timezone.utc)
    assert repository.update(UID, {"run_mode": "compare", "claim_counts": True}, now=now) == (
        {"run_mode": "compare", "claim_counts": True}, 1, {"run_mode": 1, "claim_counts": 1})
    assert repository.update(UID, {"run_mode": None, "agreement_display": "off"}) == (
        {"claim_counts": True, "agreement_display": "off"}, 2, {"run_mode": 2, "claim_counts": 1, "agreement_display": 2})
    assert repository.get(UID) == (
        {"claim_counts": True, "agreement_display": "off"}, 2, {"run_mode": 2, "claim_counts": 1, "agreement_display": 2})
    stored = database.documents[SETTINGS_PATH]
    assert set(stored) == {"values", "revision", "field_revisions", "updated_at"}


def test_the_retired_agent_preferences_vanish_from_a_stored_account(repository, database):
    """The Agent's own settings from before its one mode: a stored
    value and its revision are not read, and the next change of the
    account leaves them out."""
    database.documents[SETTINGS_PATH] = {
        "values": {"agent_preferences": {"depth": "quick", "quorum": "fast", "autonomy": "free", "judges": "off",
                                         "audit": "on", "vm": "on"}, "claim_counts": True},
        "revision": 3, "field_revisions": {"agent_preferences": 2, "claim_counts": 3}}
    assert repository.get(UID) == ({"claim_counts": True}, 3, {"claim_counts": 3})
    assert repository.update(UID, {"run_mode": "agent"}) == (
        {"claim_counts": True, "run_mode": "agent"}, 4, {"claim_counts": 3, "run_mode": 4})
    stored = database.documents[SETTINGS_PATH]
    assert "agent_preferences" not in stored["values"] and "agent_preferences" not in stored["field_revisions"]
    with pytest.raises(ValueError):
        repository.update(UID, {"agent_preferences": {"vm": "on"}})


def test_update_drops_a_stored_value_that_no_longer_validates(repository, database):
    database.documents[SETTINGS_PATH] = {"values": {"run_mode": "legacy", "claim_counts": True}, "revision": 4}
    assert repository.get(UID) == ({"claim_counts": True}, 4, {})
    assert repository.update(UID, {"agreement_display": "summary"}) == (
        {"claim_counts": True, "agreement_display": "summary"}, 5, {"agreement_display": 5})


@pytest.mark.parametrize("stored", ["7", -3, None, True, 2.5])
def test_a_damaged_revision_still_reads_as_an_account_with_settings(repository, database, stored):
    database.documents[SETTINGS_PATH] = {"values": {"claim_counts": True}, "revision": stored,
                                         "field_revisions": {"claim_counts": "x", "theme": 3}}
    assert repository.get(UID) == ({"claim_counts": True}, 1, {})
    assert repository.update(UID, {"run_mode": "agent"})[1] == 2


def test_update_refuses_unknown_settings(repository, database):
    with pytest.raises(ValueError):
        repository.update(UID, {"theme": "dark"})
    assert SETTINGS_PATH not in database.documents


def test_settings_cannot_be_written_while_the_account_is_deleted(repository, database):
    database.collection(persistence_guard.ACCOUNT_DELETION_JOBS_COLLECTION).document(UID).set({"status": "pending"})
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repository.update(UID, {"run_mode": "agent"})
    assert SETTINGS_PATH not in database.documents


def test_account_deletion_removes_the_settings(repository, database):
    repository.update(UID, {"run_mode": "agent"})
    FirestoreAccountDeletion(database)._delete_user_subcollections(UID)
    assert SETTINGS_PATH not in database.documents


# --- HTTP ---------------------------------------------------------------------


class StubRepository:
    def __init__(self):
        self.values, self.revision, self.field_revisions = {}, 0, {}
        self.updates = []
        self.error = None

    def get(self, uid):
        if self.error:
            raise self.error
        return AccountSettings(dict(self.values), self.revision, dict(self.field_revisions))

    def update(self, uid, changes):
        if self.error:
            raise self.error
        self.updates.append((uid, changes))
        self.revision += 1
        for name, value in changes.items():
            if value is None:
                self.values.pop(name, None)
            else:
                self.values[name] = value
            self.field_revisions[name] = self.revision
        return self.get(uid)


@pytest.fixture
def settings_api(monkeypatch):
    limiter.reset()
    api_uid_limiter.reset()
    stub = StubRepository()
    monkeypatch.setattr(users_router, "user_settings_repository", stub)
    monkeypatch.setattr(users_router, "verify_user_token", lambda token, **kw: UID)
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(users_router.router)
    return TestClient(app), stub


def test_settings_require_authentication(settings_api):
    client, stub = settings_api
    assert client.get("/api/my/settings").status_code == 401
    assert client.patch("/api/my/settings", json={"settings": {"run_mode": "agent"}}).status_code == 401
    assert stub.updates == []


def test_get_returns_the_stored_settings_and_revision(settings_api):
    client, stub = settings_api
    assert client.get("/api/my/settings", headers=AUTH).json() == {
        "settings": {}, "revision": 0, "field_revisions": {}}
    stub.values, stub.revision, stub.field_revisions = {"run_mode": "compare"}, 3, {"run_mode": 2}
    assert client.get("/api/my/settings", headers=AUTH).json() == {
        "settings": {"run_mode": "compare"}, "revision": 3, "field_revisions": {"run_mode": 2}}


def test_patch_changes_named_settings_and_null_resets(settings_api):
    client, stub = settings_api
    response = client.patch("/api/my/settings", headers=AUTH, json={"settings": {
        "run_mode": "compare",
        "agent_model": {"model_id": "anthropic/claude-sonnet-5.5", "reasoning_effort": "medium"},
        "compare_models": {"OpenAI": {"enabled": False, "model": "gpt-5.6-luna"}, "Meta": {"enabled": True}},
        "consensus_preset": "custom",
        "consensus_highlights": "none",
    }})
    assert response.status_code == 200
    assert response.json()["revision"] == 1
    assert response.json()["rejected"] == []
    assert stub.updates[-1] == (UID, {
        "run_mode": "compare",
        "agent_model": {"model_id": "anthropic/claude-sonnet-5.5", "reasoning_effort": "medium"},
        "compare_models": {"OpenAI": {"enabled": False, "model": "gpt-5.6-luna"}, "Meta": {"enabled": True}},
        "consensus_preset": "custom",
        "consensus_highlights": "none",
    })
    response = client.patch("/api/my/settings", headers=AUTH, json={"settings": {"run_mode": None}})
    assert response.status_code == 200
    assert "run_mode" not in response.json()["settings"]
    assert stub.updates[-1] == (UID, {"run_mode": None})


@pytest.mark.parametrize("settings", [
    {"theme": "dark"},
    {"run_mode": "fast"},
    {"agreement_display": "never"},
    {"agent_model": {"model_id": "x", "reasoning_effort": "turbo"}},
    {"agent_model": {"reasoning_effort": "low"}},
    {"compare_models": {"Open<AI>": {"enabled": True}}},
    {"compare_models": {"OpenAI": {"enabled": True, "colour": "red"}}},
    {"compare_models": {f"Family{index}": {"enabled": True} for index in range(user_settings.MAX_COMPARE_FAMILIES + 1)}},
    {"consensus_model": "gpt 5"},
    {"consensus_preset": "High Quality"},
    {"system_prompt": "x" * (user_settings.MAX_SYSTEM_PROMPT_CHARS + 1)},
    {"system_prompt": "ä" * (user_settings.MAX_SYSTEM_PROMPT_BYTES // 2 + 1)},
    {"reviewer_instructions": "x" * (user_settings.MAX_REVIEWER_INSTRUCTIONS_CHARS + 1)},
    {"reviewer_instructions": 7},
])
def test_patch_refuses_a_value_outside_the_rules_and_keeps_the_others(settings_api, settings):
    client, stub = settings_api
    response = client.patch("/api/my/settings", headers=AUTH,
                            json={"settings": {**settings, "claim_counts": True}})
    assert response.status_code == 200
    assert response.json()["rejected"] == list(settings)
    assert stub.updates == [(UID, {"claim_counts": True})]


def test_an_older_page_still_sending_the_agent_preferences_saves_the_rest(settings_api):
    """Before the Agent's one mode a page sent answer depth,
    answer start, Agent freedom, answer check, audit and VM as
    agent_preferences: rejected alone, the other settings are saved."""
    client, stub = settings_api
    legacy = {"depth": "quick", "quorum": "fast", "autonomy": "free", "judges": "off", "audit": "on", "vm": "on"}
    response = client.patch("/api/my/settings", headers=AUTH,
                            json={"settings": {"agent_preferences": legacy, "claim_counts": True}})
    assert response.status_code == 200 and response.json()["rejected"] == ["agent_preferences"]
    assert stub.updates == [(UID, {"claim_counts": True})]
    # Its first upload to a new account names every setting it knows: still a settings change.
    everything = {**{name: None for name in user_settings.SETTING_NAMES}, "agent_preferences": legacy}
    response = client.patch("/api/my/settings", headers=AUTH, json={"settings": everything})
    assert response.status_code == 200 and response.json()["rejected"] == ["agent_preferences"]


def test_patch_with_only_refused_values_writes_nothing(settings_api):
    client, stub = settings_api
    response = client.patch("/api/my/settings", headers=AUTH, json={"settings": {"run_mode": "fast"}})
    assert response.status_code == 200
    assert response.json() == {"settings": {}, "revision": 0, "field_revisions": {}, "rejected": ["run_mode"]}
    assert stub.updates == []


@pytest.mark.parametrize("body", [
    {"settings": {}},
    {"settings": None},
    {"settings": ["run_mode"]},
    {"settings": {f"name{index}": 1 for index in range(user_settings.MAX_PATCH_FIELDS + 1)}},
    {"settings": {"run_mode": "agent"}, "revision": 1},
])
def test_patch_refuses_a_malformed_request(settings_api, body):
    client, stub = settings_api
    response = client.patch("/api/my/settings", headers=AUTH, json=body)
    assert response.status_code == 422
    assert stub.updates == []


def test_patch_is_limited_per_account(settings_api, monkeypatch):
    client, stub = settings_api
    monkeypatch.setattr(api_uid_limiter, "_enabled", True)
    for _ in range(60):
        assert client.patch("/api/my/settings", headers=AUTH, json={"settings": {"claim_counts": True}}).status_code == 200
    assert client.patch("/api/my/settings", headers=AUTH, json={"settings": {"claim_counts": True}}).status_code == 429


def test_patch_is_refused_while_the_account_is_deleted(settings_api):
    client, stub = settings_api
    stub.error = persistence_guard.AccountDeletionInProgress("deleting")
    response = client.patch("/api/my/settings", headers=AUTH, json={"settings": {"run_mode": "agent"}})
    assert response.status_code == 403


def test_storage_failures_answer_503_without_details(settings_api):
    client, stub = settings_api
    stub.error = RuntimeError("firestore says no: secret-detail")
    for response in (
        client.get("/api/my/settings", headers=AUTH),
        client.patch("/api/my/settings", headers=AUTH, json={"settings": {"run_mode": "agent"}}),
    ):
        assert response.status_code == 503
        assert "secret-detail" not in response.text


# --- Browser and server agree -------------------------------------------------


def test_the_browser_keeps_and_checks_the_settings_the_server_stores():
    """A value the browser accepts must be one the server stores; a refused
    PATCH drops the change (static/js/user-settings.js)."""
    import json
    import re
    from pathlib import Path
    from typing import get_args

    from app.services.llm.agent_client import REASONING_EFFORT_PATTERN

    source = (Path(__file__).resolve().parents[1] / "static/js/user-settings.js").read_text(encoding="utf-8")

    def const(name):
        match = re.search(rf"^  const {name} = (.+?);$", source, re.MULTILINE | re.DOTALL)
        assert match, name
        return match.group(1)

    def choices(annotation):
        return sorted(value for arg in get_args(annotation) for value in (get_args(arg) or [arg]) if value is not type(None))

    fields = UserSettings.model_fields
    assert const("MODEL_ID") == f"/{user_settings.MODEL_ID_PATTERN}/"
    assert const("FAMILY_LABEL") == f"/{user_settings.FAMILY_LABEL_PATTERN}/"
    assert const("PRESET_ID") == f"/{user_settings.PRESET_ID_PATTERN}/"
    assert const("REASONING_EFFORT") == f"/{REASONING_EFFORT_PATTERN}/"
    assert int(const("MAX_COMPARE_FAMILIES")) == user_settings.MAX_COMPARE_FAMILIES
    assert int(const("MAX_SYSTEM_PROMPT_CHARS")) == user_settings.MAX_SYSTEM_PROMPT_CHARS
    assert int(const("MAX_SYSTEM_PROMPT_BYTES")) == user_settings.MAX_SYSTEM_PROMPT_BYTES
    assert int(const("MAX_REVIEWER_INSTRUCTIONS_CHARS")) == user_settings.MAX_REVIEWER_INSTRUCTIONS_CHARS
    assert int(const("PLAN_OFFER_DAYS")) == user_settings.PLAN_OFFER_DAYS
    assert sorted(json.loads(const("RUN_MODES"))) == choices(fields["run_mode"].annotation)
    assert sorted(json.loads(const("AGREEMENT_DISPLAY_MODES"))) == choices(fields["agreement_display"].annotation)
    assert sorted(json.loads(const("HIGHLIGHT_FILTERS")) + ["none"]) == choices(fields["consensus_highlights"].annotation)
    definitions = re.search(r"const DEFINITIONS = Object\.freeze\(\{(.+?)\}\);", source, re.DOTALL).group(1)
    # Only tabs of an older version still send that one.
    assert re.findall(r"^    (\w+):", definitions, re.MULTILINE) == [name for name in user_settings.SETTING_NAMES if name != "plan_check_explained"]


def test_setup_wish_carries_only_known_plan_choices():
    for plan in ("chatgpt", "claude", "gemini", "both", "other"):
        data = {"plan_wish": {"day": "2026-12-22", "opened": False, "scope": plan}}
        assert user_settings.sanitize_settings(data) == ({} if plan == "other" else data)
