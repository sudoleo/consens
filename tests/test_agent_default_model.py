"""The Agent's default chat model: Claude Sonnet 5.5 (blind
writer test), open to every tier as "Early access" and resolvable from the
built-in catalogue even when OpenRouter's live catalogue is unreachable."""
from app.services.llm import agent_model_metadata as metadata
from app.services.llm.agent_client import AgentModel, agent_model, agent_model_label, agent_model_options, agent_models, resolve_agent_model


def baseline():
    return {key: {**value, "_version": metadata.BASELINE["version"]} for key, value in metadata.BASELINE["models"].items()}


def test_default_is_sonnet_and_works_from_the_builtin_catalogue(monkeypatch):
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    assert AgentModel().model == "anthropic/claude-sonnet-5.5"
    model = agent_model(_metadata=baseline())
    assert model.model == "anthropic/claude-sonnet-5.5" and model.label == "Claude Sonnet 5.5"


def test_default_is_listed_once_and_resolves_by_registry_or_openrouter_id(monkeypatch):
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    monkeypatch.setattr(metadata, "snapshot", baseline)
    models = [model for model, _ in agent_models()]
    ids = [model.selection_id for model in models]
    assert len(ids) == len(set(ids)) and sum(model.model == "anthropic/claude-sonnet-5.5" for model in models) == 1
    default = models[0]
    # Older clients may still send the default by its OpenRouter ID.
    assert resolve_agent_model(default.model).selection_id == default.selection_id


def test_default_is_offered_as_early_access_not_pro(monkeypatch):
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    monkeypatch.setattr(metadata, "snapshot", baseline)
    import app.core.config as cfg
    # In production the registry lists Sonnet 5.5 as premium; the ID is the
    # registry ID there and the OpenRouter ID in this bare test registry.
    default_id = agent_model().selection_id
    monkeypatch.setattr(cfg, "PREMIUM_MODELS", [*cfg.PREMIUM_MODELS, default_id])
    options = agent_model_options()
    default = options["models"][0]
    assert default["id"] == default_id
    assert default["premium"] is False and default["early_access"] is True
    assert all(item.get("early_access") is not True for item in options["models"][1:])


def test_free_accounts_may_chat_with_the_default_but_not_compare_against_it(monkeypatch):
    from fastapi import HTTPException
    import app.core.config as cfg
    from app.api.routers import agent as agent_router
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    monkeypatch.setattr(metadata, "snapshot", baseline)
    default_id = agent_model().selection_id
    monkeypatch.setattr(cfg, "PREMIUM_MODELS", [*cfg.PREMIUM_MODELS, default_id])
    monkeypatch.setattr(agent_router, "_premium_allowed", lambda uid: False)
    assert agent_router.default_agent_model_id() == default_id
    agent_router.require_model_access("free-user", ["gpt-6-luna"])
    try:
        agent_router.require_model_access("free-user", [default_id])
    except HTTPException as exc:
        assert exc.status_code == 403
    else:
        raise AssertionError("Sonnet as a comparison model must stay Pro")


def test_a_migrated_id_does_not_open_its_premium_successor(monkeypatch):
    # kimi-k3 became Kimi K3.1 Pro: the old ID is no longer in
    # the premium list itself, but comparison_selection runs its Pro successor.
    import pytest
    from fastapi import HTTPException
    import app.core.config as cfg
    from app.api.routers import agent as agent_router
    monkeypatch.setattr(agent_router, "_premium_allowed", lambda uid: False)
    successor = cfg.canonical_model_id(cfg.KIMI_K3_MODEL, "kimi")
    assert successor != cfg.KIMI_K3_MODEL and successor in cfg.PREMIUM_MODELS
    with pytest.raises(HTTPException) as refused:
        agent_router.require_model_access("free-user", [cfg.KIMI_K3_MODEL])
    assert refused.value.status_code == 403


def test_catalog_maps_migrated_ids_to_listed_successors(monkeypatch):
    # The browser maps a saved, migrated chat model (grok-4.3-no-reasoning)
    # like resolve_agent_model instead of resetting it to the default.
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    monkeypatch.setattr(metadata, "snapshot", baseline)
    import app.core.config as cfg
    options = agent_model_options()
    ids = {item["id"] for item in options["models"]}
    target = options["models"][0]["id"]
    monkeypatch.setitem(cfg.PROVIDER_MODEL_MIGRATIONS, "test-family", {"legacy-id": target, "gone-id": "not-listed"})
    aliases = agent_model_options()["aliases"]
    assert aliases["legacy-id"] == target
    assert "gone-id" not in aliases
    assert all(value in ids and key not in ids for key, value in aliases.items())


def test_accounts_without_a_pick_start_on_ember_1_1(monkeypatch):
    import app.core.config as cfg
    from app.services.llm import agent_client
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    monkeypatch.setattr(metadata, "snapshot", baseline)
    operator_default = agent_model().selection_id
    assert agent_client.CHAT_DEFAULT_MODEL == cfg.MUSE_EMBER_11_MODEL != operator_default
    # The paid model, never the free variant (config.MUSE_EMBER_11_MODEL).
    assert cfg.openrouter_model_id(cfg.MUSE_EMBER_11_MODEL, "meta") == "meta/muse-ember-1.1"

    options = agent_model_options()
    assert options["default_model_id"] == cfg.MUSE_EMBER_11_MODEL
    # What runs without a model takes the same one: a watch, a helper, the cloud computer.
    assert resolve_agent_model().selection_id == cfg.MUSE_EMBER_11_MODEL
    assert agent_client.free_default_effort() == agent_client.free_default_effort(cfg.MUSE_EMBER_11_MODEL) == "medium"
    # The operator's stays first and free for every tier.
    assert agent_client.default_agent_model_id() == operator_default
    assert options["models"][0]["id"] == operator_default and options["models"][0]["early_access"] is True

    # Premium, or without catalog data: accounts get the operator default instead.
    with monkeypatch.context() as patch:
        patch.setattr(cfg, "PREMIUM_MODELS", [*cfg.PREMIUM_MODELS, cfg.MUSE_EMBER_11_MODEL])
        assert agent_model_options()["default_model_id"] == resolve_agent_model().selection_id == operator_default
    with monkeypatch.context() as patch:
        patch.setattr(metadata, "snapshot", lambda: {key: value for key, value in baseline().items()
                                                     if key != "meta/muse-ember-1.1"})
        assert agent_model_options()["default_model_id"] == resolve_agent_model().selection_id == operator_default


def test_the_first_frame_names_the_model_a_new_account_gets(monkeypatch):
    import app.core.config as cfg
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    monkeypatch.setattr(metadata, "snapshot", baseline)
    def picked():
        options = agent_model_options()
        return next(item["label"] for item in options["models"] if item["id"] == options["default_model_id"])
    assert agent_model_label() == picked() == "Muse Ember 1.1"
    # Pro only: a new account gets the operator's default, and so says the page.
    monkeypatch.setattr(cfg, "PREMIUM_MODELS", [*cfg.PREMIUM_MODELS, cfg.MUSE_EMBER_11_MODEL])
    assert agent_model_label() == picked() == "Claude Sonnet 5.5"


def test_an_unreachable_default_offers_gemini_flash_lite_open_to_every_tier(monkeypatch):
    import app.core.config as cfg
    from app.services.llm import agent_client
    monkeypatch.delenv("AGENT_MODEL", raising=False)
    monkeypatch.setattr(metadata, "snapshot", baseline)
    assert agent_client.CHAT_FALLBACK_MODEL == cfg.DEFAULT_GEMINI_MODEL
    options = agent_model_options()
    assert options["fallback_model_id"] == cfg.DEFAULT_GEMINI_MODEL != options["default_model_id"]
    fallback = next(item for item in options["models"] if item["id"] == options["fallback_model_id"])
    assert fallback["available"] is True and fallback["premium"] is False

    # Never a model a free account cannot send with, nor the default itself.
    with monkeypatch.context() as patch:
        patch.setattr(cfg, "PREMIUM_MODELS", [*cfg.PREMIUM_MODELS, cfg.DEFAULT_GEMINI_MODEL])
        assert agent_model_options()["fallback_model_id"] is None
    with monkeypatch.context() as patch:
        patch.setattr(agent_client, "CHAT_DEFAULT_MODEL", cfg.DEFAULT_GEMINI_MODEL)
        options = agent_model_options()
        assert options["default_model_id"] == cfg.DEFAULT_GEMINI_MODEL and options["fallback_model_id"] is None


def test_ember_1_1_reasons_on_its_own_as_chat_model_and_low_elsewhere():
    import app.core.config as cfg
    entry = cfg.get_model_config(cfg.MUSE_EMBER_11_MODEL, "meta")
    assert entry.label == "Muse Ember 1.1" and entry.internal_id not in cfg.PREMIUM_MODELS
    assert entry.request_config["reasoning"] == {"effort": "low"}
    assert "reasoning" not in cfg.chat_request_config(entry)
