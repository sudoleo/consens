from app.services.connect_state import installs_of, providers_of, same_states


def test_only_the_masked_account_format_can_be_stored():
    def account(value):
        return providers_of({"chatgpt": {"account": value}})["chatgpt"]["account"]

    for address in ("one@example.invalid", "a*b@example.invalid", "a…e@example.invalid", "abcdef…g@h…i.org"):
        assert not account(address)
    for address in ("a…@e….org", "a…e@e…e.org", "lon…g@e…e.org"):
        assert account(address) == address


def test_only_known_sign_in_outcomes_travel_with_the_active_registration():
    assert installs_of(3) == 3
    attempt = {"at": 1800000000000, "result": "rejected", "detail": "provider_busy"}
    plan = {"state": "ready", "attempt": {**attempt, "extra": "private"}, "busy": True, "models_stale": True, "models": [{"id": "test"}]}
    result = providers_of({"chatgpt": plan})["chatgpt"]
    assert result["attempt"] == attempt and result["busy"] and result["models_stale"]
    for field in attempt:
        assert "attempt" not in providers_of({"chatgpt": {**plan, "attempt": {**attempt, field: "private"}}})["chatgpt"]


def test_setup_hears_about_attempts_work_and_model_freshness_while_ready():
    ready = {"state": "ready", "detail": "", "models": [{"id": "test"}]}
    attempt = {"at": 1800000000000, "result": "failed", "detail": "provider_busy"}
    for change in ({"attempt": attempt}, {"busy": True}, {"models_stale": True}):
        before = providers_of({"chatgpt": ready})
        after = providers_of({"chatgpt": {**ready, **change}})
        assert not same_states(before, after)
        assert not same_states(after, before)


def test_only_opaque_claude_update_targets_reach_the_setup_screen():
    def state(target):
        return providers_of({"claude": {"state": "error", "detail": "update_required", "target": target}})

    assert state("1" * 32)["claude"]["target"] == "1" * 32
    assert not same_states(state("1" * 32), state("2" * 32))
    for other in ("/private/folder", "1" * 31, 123, None):
        assert "target" not in state(other)["claude"]
