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
    for change in ({"pending": "a" * 32}, {"attempt": attempt}, {"sign_in": "a" * 24}, {"busy": True}, {"models_stale": True}):
        before = providers_of({"chatgpt": ready})
        after = providers_of({"chatgpt": {**ready, **change}})
        assert not same_states(before, after)
        assert not same_states(after, before)


def test_only_an_opaque_chatgpt_attempt_can_be_cancelled():
    for plan, value in (("chatgpt", "private"), ("chatgpt", "f" * 31), ("claude", "a" * 32), ("chatgpt", 3)):
        assert "pending" not in providers_of({plan: {"state": "ready", "pending": value}})[plan]


def test_only_a_live_chatgpt_sign_in_has_a_registration_tag():
    for plan, state, tag in (("chatgpt", "ready", "private"), ("claude", "ready", "a" * 24),
                             ("chatgpt", "signed_out", "a" * 24)):
        assert "sign_in" not in providers_of({plan: {"state": state, "sign_in": tag}})[plan]


def test_only_opaque_claude_update_targets_reach_the_setup_screen():
    def state(target):
        return providers_of({"claude": {"state": "error", "detail": "update_required", "target": target}})

    assert state("1" * 32)["claude"]["target"] == "1" * 32
    assert not same_states(state("1" * 32), state("2" * 32))
    for other in ("/private/folder", "1" * 31, 123, None):
        assert "target" not in state(other)["claude"]


def test_every_tab_hears_what_became_of_the_claude_window():
    out = {"state": "signed_out", "detail": "signed_out"}
    def shown(attempt, **more):
        return providers_of({"claude": {**out, **more, "attempt": attempt}})["claude"].get("attempt")
    for window in ("opening", "open", "closed", "locked", "computer_busy", "unavailable"):
        assert shown({"at": 1800000000000, "window": window, "path": "private"}) == {"at": 1800000000000, "window": window}
    for wrong in ({"at": 1800000000000}, {"at": 1800000000000, "window": "private"}, {"at": 5, "window": "open"}, {"at": 1800000000000, "window": ["open"]}):
        assert shown(wrong) is None
    assert shown({"at": 1800000000000, "window": "open"}, state="ready") is None
    opening, opened = ({"claude": {**out, "attempt": {"at": 1800000000000, "window": window}}} for window in ("opening", "open"))
    assert not same_states(providers_of(opening), providers_of(opened))
