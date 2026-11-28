import unittest
from pathlib import Path

from fastapi import HTTPException

import app.core.config as cfg
from app.api.routers.admin import (
    ADMIN_META_KEY,
    PROVIDER_KEYS,
    _admin_meta,
    _server_enforced_models,
    normalize_models_document,
)
from app.api.routers.chat import parse_boolean_flag, validate_question_word_limit
from app.services.llm.base import validate_model
from app.services.llm.engines import build_provider_payload
from app.services.llm.citations import source_response


ROOT = Path(__file__).resolve().parents[1]


def contains_value(value, needle):
    if isinstance(value, dict):
        return any(contains_value(k, needle) or contains_value(v, needle) for k, v in value.items())
    if isinstance(value, list):
        return any(contains_value(item, needle) for item in value)
    return value == needle


class ExistingModelFlowTests(unittest.TestCase):
    def assert_allowed_keys(self, payload, allowed):
        self.assertLessEqual(set(payload), allowed)

    def assert_internal_id_not_sent(self, request):
        self.assertFalse(contains_value(request["payload"], request["internal_model"]))
        if "model" in request["payload"]:
            self.assertNotEqual(request["payload"]["model"], request["internal_model"])

    def test_normal_pro_models_keep_api_names_without_low_payloads(self):
        cases = [
            ("openai", "gpt-5.5", "openai/gpt-5.5"),
            ("anthropic", cfg.ANTHROPIC_PRO_MODEL, "anthropic/claude-opus-5.5"),
            ("gemini", cfg.GEMINI_PRO_MODEL, "google/gemini-4-carbon"),
        ]

        for provider, model_id, api_model in cases:
            with self.subTest(provider=provider):
                request = build_provider_payload(
                    provider,
                    question="payload dry run",
                    system_prompt="system",
                    model_override=model_id,
                    max_output_tokens=123,
                )
                self.assertEqual(request["provider"], provider)
                self.assertEqual(request["internal_model"], model_id)
                self.assertEqual(request["api_model"], api_model)
                if "model" in request["payload"]:
                    self.assertEqual(request["payload"]["model"], api_model)
                self.assertFalse(request["is_low_reasoning"])
                self.assertNotIn("thinking", request["payload"])
                self.assertNotIn("output_config", request["payload"])
                self.assertNotIn("reasoning", request["payload"])
                self.assertNotIn("reasoning_effort", request["payload"])

    def test_all_allowed_model_configs_use_openrouter_ids_without_changing_keys(self):
        expected_prefixes = {
            "openai": "openai/",
            "mistral": "mistralai/",
            "anthropic": "anthropic/",
            "gemini": "google/",
            "deepseek": "deepseek/",
            "grok": "x-ai/",
            "kimi": "moonshotai/",
            "glm": "z-ai/",
            "meta": "meta/",
            "qwen": "qwen/",
            "xiaomi": "xiaomi/",
        }
        for provider, model_ids in cfg._provider_allowed_sets().items():
            for model_id in model_ids:
                with self.subTest(provider=provider, model=model_id):
                    config = cfg.get_model_config(model_id, provider)
                    self.assertEqual(config.internal_id, model_id)
                    self.assertEqual(config.provider, provider)
                    self.assertTrue(config.api_model.startswith(expected_prefixes[provider]))
                    self.assertEqual(config.label, cfg.get_model_label(model_id))
        self.assertEqual(
            cfg.virtual_model_ids()[cfg.DEFAULT_MISTRAL_MODEL],
            "mistralai/mistral-small-2603",
        )
        self.assertEqual(
            cfg.openrouter_model_id("claude-opus-4-8", "anthropic"),
            "anthropic/claude-opus-4.8",
        )

    def test_grok_43_is_one_free_model_whose_reasoning_the_switch_sets(self):
        """Kein "Grok 4.3 · No reasoning"/"· Reasoning":
        die Stufe ist eine Einstellung, kein eigenes Modell. Alte IDs migrieren."""
        for legacy in (cfg.GROK_NO_REASONING_MODEL, "grok-4.20-non-reasoning", "grok-4.20"):
            with self.subTest(model=legacy):
                self.assertEqual(cfg.canonical_model_id(legacy, "grok"), "grok-4.3")
                self.assertEqual(cfg.canonical_model_id(legacy), "grok-4.3")
                self.assertNotIn(legacy, cfg.PROVIDERS["grok"].models)
        request = build_provider_payload(
            "grok",
            question="payload dry run",
            system_prompt="system",
            model_override=cfg.GROK_NO_REASONING_MODEL,
            max_output_tokens=123,
        )
        self.assertEqual(request["internal_model"], "grok-4.3")
        self.assertEqual(request["api_model"], "x-ai/grok-4.3")
        # No pinned level: the model's own default ("low" at OpenRouter).
        self.assertNotIn("reasoning", request["payload"])
        self.assertNotIn("grok-4.3", cfg.PREMIUM_MODELS)
        self.assertEqual(cfg.DEFAULT_MODEL_BY_PROVIDER["grok"], "grok-4.3")

        reasoning_request = build_provider_payload(
            "grok",
            question="payload dry run",
            system_prompt="system",
            model_override="grok-4.3",
            deep_search=True,
            max_output_tokens=123,
        )
        self.assertEqual(reasoning_request["payload"]["reasoning"], {"effort": cfg.REASONING_EFFORT_ON})
        # The Pro alias is the current Pro Grok.
        self.assertEqual(cfg.PROVIDERS["grok"].pro_model, "grok-4.7")
        self.assertIn("grok-4.7", cfg.PREMIUM_MODELS)

    def test_deepseek_v4_flash_migrates_to_v41_flash(self):
        """V4 Flash war als Vergleichsantwort in Prod (gemessen 2026-10-15) dreimal
        so langsam wie V4.1 Flash. Gespeicherte Auswahlen, Presets und
        Admin-Listen mit der alten ID laufen auf V4.1 Flash."""
        legacy, current = "deepseek-v4-flash", "deepseek-v4.1-flash"
        self.assertEqual(cfg.DEEPSEEK_FLASH_MODEL, current)
        self.assertEqual(cfg.canonical_model_id(legacy, "deepseek"), current)
        self.assertEqual(cfg.canonical_model_id(legacy), current)
        self.assertNotIn(legacy, cfg.PROVIDERS["deepseek"].models)
        self.assertIn(current, cfg.PROVIDERS["deepseek"].models)
        self.assertNotIn(current, cfg.PREMIUM_MODELS)
        self.assertEqual(cfg.DEFAULT_MODEL_BY_PROVIDER["deepseek"], current)
        self.assertEqual(cfg.get_model_label(current), "DeepSeek V4.1 Flash")
        for preset in ("fast", "balanced"):
            self.assertEqual(cfg._BASE_CONSENSUS_PRESET_MODELS[preset]["answers"]["deepseek"], current)
        request = build_provider_payload(
            "deepseek", question="payload dry run", system_prompt="system",
            model_override=legacy, max_output_tokens=123,
        )
        self.assertEqual(request["internal_model"], current)
        self.assertEqual(request["api_model"], "deepseek/deepseek-v4.1-flash")
        normalized = normalize_models_document({
            "deepseek": [legacy, current, cfg.DEEPSEEK_PRO_MODEL],
            "premium": [cfg.DEEPSEEK_PRO_MODEL],
            "defaults": {"deepseek": legacy},
        })
        self.assertEqual(normalized["deepseek"], [current, cfg.DEEPSEEK_PRO_MODEL])
        self.assertEqual(normalized["defaults"]["deepseek"], current)

    def test_deepseek_v4_pro_migrates_to_v41_flash_1017(self):
        """V4.1 Flash 1017 liegt bei Artificial Analysis (Stand 2026-10-29) klar
        vor V4 Pro und kostet weniger. Prod speichert V4 Pro in High Quality,
        in der Familienliste und als Premium; alles laeuft ohne Firestore-Write
        auf 1017. Daily und Open Models bleiben bei V4.1 Flash."""
        legacy, current = "deepseek-v4-pro", "deepseek-v4.1-flash-1017"
        self.assertEqual(cfg.DEEPSEEK_PRO_MODEL, current)
        self.assertEqual(cfg.canonical_model_id(legacy, "deepseek"), current)
        self.assertEqual(cfg.canonical_model_id(legacy), current)
        self.assertNotIn(legacy, cfg.PROVIDERS["deepseek"].models)
        self.assertIn(current, cfg.PROVIDERS["deepseek"].models)
        # DeepSeek's Pro slot is open to every tier (FREE_PRO_MODELS).
        self.assertNotIn(current, cfg.PREMIUM_MODELS)
        self.assertNotIn(legacy, cfg.PREMIUM_MODELS)
        self.assertEqual(cfg.CONSENSUS_ENGINE_ALIASES["DeepSeek-Pro"], ("deepseek", current))
        self.assertEqual(cfg.get_model_label(current), "DeepSeek V4.1 Flash 1017")
        self.assertEqual(cfg.FREE_DEFAULT_MODEL_BY_PROVIDER["deepseek"], cfg.DEEPSEEK_FLASH_MODEL)
        request = build_provider_payload(
            "deepseek", question="payload dry run", system_prompt="system",
            model_override=legacy, max_output_tokens=123,
        )
        self.assertEqual(request["internal_model"], current)
        self.assertEqual(request["api_model"], "deepseek/deepseek-v4.1-flash-1017")
        normalized = normalize_models_document({
            "deepseek": [cfg.DEEPSEEK_FLASH_MODEL, legacy],
            "premium": [legacy],
            "defaults": {"deepseek": cfg.DEEPSEEK_FLASH_MODEL},
        })
        self.assertEqual(normalized["deepseek"], [cfg.DEEPSEEK_FLASH_MODEL, current])
        self.assertNotIn(current, normalized["premium"])
        self.assertNotIn(legacy, normalized["premium"])
        stored = {"glm": cfg.GLM_PRO_MODEL, "anthropic": cfg.ANTHROPIC_PRO_MODEL, "grok": cfg.GROK_PRO_MODEL,
                  "gemini": cfg.GEMINI_PRO_MODEL, "deepseek": legacy, "openai": cfg.OPENAI_SOL_MODEL}
        self.assertEqual(cfg._normalize_preset_answers("thorough", stored)["deepseek"], current)
        for preset in ("fast", "balanced"):
            self.assertEqual(cfg._BASE_CONSENSUS_PRESET_MODELS[preset]["answers"]["deepseek"],
                             cfg.DEEPSEEK_FLASH_MODEL)

    def test_kimi_k3_migrates_to_k31_pro(self):
        """K3.1 Pro kostet auf der Moonshot-Route (Stand 2026-10-25) 2/10 $
        statt 3/15 $ und suchte mit "low" jedes Mal. Gespeicherte Auswahlen
        und die Prod-Liste mit K3 laufen auf K3.1 Pro, das Premium bleibt."""
        legacy, current = "kimi-k3", "kimi-k3.1-pro"
        self.assertEqual(cfg.KIMI_PRO_MODEL, current)
        self.assertEqual(cfg.canonical_model_id(legacy, "kimi"), current)
        self.assertEqual(cfg.canonical_model_id(legacy), current)
        self.assertNotIn(legacy, cfg.PROVIDERS["kimi"].models)
        self.assertIn(current, cfg.PROVIDERS["kimi"].models)
        self.assertIn(current, cfg.PREMIUM_MODELS)
        self.assertEqual(cfg.CONSENSUS_ENGINE_ALIASES["Kimi-Pro"], ("kimi", current))
        self.assertEqual(cfg.get_model_label(current), "Kimi K3.1 Pro")
        request = build_provider_payload(
            "kimi", question="payload dry run", system_prompt="system",
            model_override=legacy, max_output_tokens=123,
        )
        self.assertEqual(request["internal_model"], current)
        self.assertEqual(request["api_model"], "moonshotai/kimi-k3.1-pro")
        self.assertEqual(request["payload"]["reasoning"], {"effort": "low"})
        self.assertEqual(request["payload"]["provider"]["only"], ["moonshotai"])
        normalized = normalize_models_document({
            "kimi": [cfg.KIMI_BASE_MODEL, legacy],
            "premium": [legacy],
            "defaults": {"kimi": cfg.KIMI_BASE_MODEL},
        })
        self.assertEqual(normalized["kimi"], [cfg.KIMI_BASE_MODEL, current])
        self.assertIn(current, normalized["premium"])
        self.assertNotIn(legacy, normalized["premium"])

    def test_mistral_defaults_use_supported_reasoning_models(self):
        default_request = build_provider_payload(
            "mistral",
            question="payload dry run",
            system_prompt="system",
            max_output_tokens=123,
        )
        self.assertEqual(default_request["api_model"], "mistralai/mistral-small-2603")
        self.assertEqual(
            default_request["payload"]["reasoning"], {"effort": "high"},
        )

        # Reasoning on keeps the default model (no Pro swap) and its Mistral
        # reasoning default.
        reasoning_request = build_provider_payload(
            "mistral",
            question="payload dry run",
            system_prompt="system",
            deep_search=True,
            max_output_tokens=123,
        )
        self.assertEqual(reasoning_request["api_model"], "mistralai/mistral-small-2603")
        self.assertEqual(
            reasoning_request["payload"]["reasoning"], {"effort": "high"},
        )
        self.assertNotIn("pixtral-large-latest", cfg.PROVIDERS["mistral"].models)

    def test_no_engine_is_forced_into_the_consensus_list_for_deep_think(self):
        # No Deep Think engine is forced into the Consensus list; only preset
        # engines are kept.
        self.assertFalse(hasattr(cfg, "DEEP_THINK_CONSENSUS_MODEL"))
        self.assertFalse(hasattr(cfg, "apply_deep_think_model"))
        self.assertFalse(hasattr(cfg, "DEEP_THINK_PROMPT"))
        normalized = cfg.normalize_consensus_models(["Grok"])
        preset_engines = {
            preset["consensus"] for preset in cfg.CONSENSUS_PRESET_MODELS.values()
        }
        self.assertEqual(set(normalized), {"Grok"} | preset_engines)

    def test_consensus_presets_are_complete_model_sets(self):
        presets = {preset["id"]: preset for preset in cfg.get_consensus_presets()}
        self.assertEqual(set(presets), {"fast", "balanced", "thorough"})
        for preset in presets.values():
            self.assertGreaterEqual(len(preset["models"]), cfg.MIN_PRESET_FAMILIES)
            self.assertLessEqual(len(preset["models"]), cfg.MAX_RUN_FAMILIES)
            self.assertLessEqual(set(preset["models"]), set(cfg.DEFAULT_MODEL_BY_PROVIDER))
            self.assertTrue(preset["consensus_model"])
        # Daily: two fast reviewers from two labs other than the default chat
        # model's.
        self.assertEqual(presets["fast"]["models"], {
            "anthropic": cfg.DEFAULT_ANTHROPIC_MODEL, "deepseek": cfg.DEEPSEEK_FLASH_MODEL,
        })
        # Open Models (ID balanced): only open-weight models, Luna writes the consensus.
        self.assertEqual(presets["balanced"]["label"], "Open Models")
        self.assertEqual(presets["balanced"]["models"], {
            "qwen": cfg.QWEN_BASE_MODEL, "deepseek": cfg.DEEPSEEK_FLASH_MODEL,
            "glm": cfg.GLM_BASE_MODEL,
        })
        self.assertFalse(set(presets["balanced"]["models"].values()) & cfg.PREMIUM_MODELS)
        self.assertEqual(presets["balanced"]["consensus_model"], cfg.OPENAI_LUNA_MODEL)
        self.assertEqual(cfg.DEFAULT_CONSENSUS_PRESET, "fast")
        # The API keeps three answers: one failed model must not fail its run.
        self.assertEqual(cfg.API_CONSENSUS_PRESET, "balanced")
        # High Quality: three strong reviewers from three labs.
        self.assertEqual(presets["thorough"]["models"], {
            "anthropic": cfg.ANTHROPIC_PRO_MODEL, "gemini": cfg.GEMINI_38_FLASH_MODEL, "grok": cfg.GROK_PRO_MODEL,
        })
        self.assertEqual(presets["thorough"]["label"], "High Quality")
        self.assertTrue(set(presets["thorough"]["models"].values()) <= cfg.PREMIUM_MODELS)
        self.assertTrue(presets["thorough"]["pro_only"])

    def test_saved_open_models_trade_gpt_oss_for_qwen(self):
        """Prod still stores Open Models with gpt-oss-120b.
        The family leaves the preset and Qwen takes its place, without a
        write to Firestore; an OpenAI model chosen on purpose stays."""
        stored = {
            "openai": cfg.OPENAI_OSS_MODEL, "gemini": cfg.GEMMA_MODEL,
            "deepseek": cfg.DEEPSEEK_FLASH_MODEL, "kimi": cfg.KIMI_BASE_MODEL,
            "glm": cfg.GLM_BASE_MODEL, "meta": cfg.MUSE_BASE_MODEL,
        }
        normalized = normalize_models_document({
            "preset_models": {"balanced": {"answers": stored, "consensus": cfg.OPENAI_LUNA_MODEL}},
        })
        answers = normalized["preset_models"]["balanced"]["answers"]
        self.assertEqual(answers, {**{k: v for k, v in stored.items() if k != "openai"},
                                   "qwen": cfg.QWEN_BASE_MODEL})
        self.assertIn(cfg.OPENAI_OSS_MODEL, cfg.PROVIDERS["openai"].models)

        chosen = normalize_models_document({
            "preset_models": {"balanced": {"answers": {**stored, "openai": cfg.OPENAI_LUNA_MODEL},
                                           "consensus": cfg.OPENAI_LUNA_MODEL}},
        })["preset_models"]["balanced"]["answers"]
        self.assertEqual(chosen["openai"], cfg.OPENAI_LUNA_MODEL)
        self.assertNotIn("qwen", chosen)

    def test_admin_normalizes_preset_models_and_keeps_free_presets_free(self):
        normalized = normalize_models_document({
            "openai": [cfg.OPENAI_LUNA_MODEL, "gpt-5.5"],
            "mistral": [cfg.DEFAULT_MISTRAL_MODEL],
            "anthropic": [cfg.DEFAULT_ANTHROPIC_MODEL],
            "gemini": [cfg.DEFAULT_GEMINI_MODEL],
            "deepseek": [cfg.DEEPSEEK_FLASH_MODEL],
            "grok": [cfg.DEFAULT_GROK_MODEL, cfg.GROK_FAST_MODEL],
            "premium": ["gpt-5.5"],
            "consensus": ["Gemini"],
            "preset_models": {
                "balanced": {
                    **cfg._BASE_CONSENSUS_PRESET_MODELS["balanced"],
                    "answers": {
                        **cfg._BASE_CONSENSUS_PRESET_MODELS["balanced"]["answers"],
                        "qwen": cfg.QWEN_PRO_MODEL,
                    },
                    "consensus": "OpenAI-Pro",
                },
                "thorough": {
                    **cfg._BASE_CONSENSUS_PRESET_MODELS["thorough"],
                    "answers": {
                        **cfg._BASE_CONSENSUS_PRESET_MODELS["thorough"]["answers"],
                        "openai": "gpt-5.5",
                    },
                },
            },
        })
        self.assertEqual(
            normalized["preset_models"]["balanced"]["answers"]["qwen"],
            cfg.QWEN_BASE_MODEL,
        )
        self.assertEqual(
            normalized["preset_models"]["balanced"]["consensus"],
            cfg.OPENAI_LUNA_MODEL,
        )
        self.assertIn(cfg.OPENAI_LUNA_MODEL, normalized["consensus"])
        # Fehlende Basis-Pro-Modelle werden nicht heimlich in die
        # Providerlisten/DB eingefuegt. Legacy-Daten fallen auf bereits
        # konfigurierte Modelle zurueck.
        thorough_answers = normalized["preset_models"]["thorough"]["answers"]
        for provider in thorough_answers:
            self.assertIn(
                thorough_answers[provider],
                normalized[provider],
            )

    def test_normalize_models_document_drops_the_old_deep_think_model(self):
        base = {
            "openai": [cfg.DEFAULT_OPENAI_MODEL],
            "mistral": [cfg.DEFAULT_MISTRAL_MODEL],
            "anthropic": [cfg.DEFAULT_ANTHROPIC_MODEL],
            "gemini": [cfg.DEFAULT_GEMINI_MODEL],
            "deepseek": [],
            "grok": [cfg.DEFAULT_GROK_MODEL],
            "premium": [],
            "consensus": ["Gemini"],
        }
        # An old document or client may still carry the field: it is
        # dropped and never pulls its engine into the Consensus list.
        normalized = normalize_models_document({**base, "deep_think_model": "Anthropic-Pro"})
        self.assertNotIn("deep_think_model", normalized)
        self.assertNotIn("Anthropic-Pro", normalized["consensus"])
        normalized = normalize_models_document(dict(base))
        self.assertNotIn("deep_think_model", normalized)

    def test_apply_judge_families_and_family_preference(self):
        from app.services.llm import consensus_engine
        snapshot = cfg.get_judge_families()
        all_keys = {"OpenRouter": "key"}
        try:
            # Auto prefers OpenAI for every engine, its own included
            # (no cross-family constraint).
            cfg.apply_judge_families({})
            for provider in cfg.PROVIDERS:
                families = consensus_engine._judge_families(provider, all_keys, count=len(cfg.PROVIDERS))
                self.assertEqual(families[0], 'openai')
                self.assertEqual(len(families), len(cfg.PROVIDERS))
            self.assertEqual(
                consensus_engine._judge_families("openai", all_keys, count=2),
                ["openai", "gemini"],
            )
            # Mapping bevorzugt die gewaehlte Familie vor der Prioritaet.
            cfg.apply_judge_families({"openai": "anthropic"})
            self.assertEqual(
                consensus_engine._judge_families("openai", all_keys, count=2),
                ["anthropic", "openai"],
            )
            # The own family is a valid choice; unknown providers are dropped.
            cfg.apply_judge_families({"openai": "openai", "gemini": "nope"})
            self.assertEqual(cfg.get_judge_families(), {"openai": "openai"})
        finally:
            cfg.apply_judge_families(snapshot)

    def test_apply_chat_memory_models_keeps_a_valid_model_per_family(self):
        """Das Chat-Memory-Modell ist je Familie konfigurierbar; ungueltige
        Werte duerfen nie durchschlagen, sonst haette ein Tippfehler im Admin
        den Kontext laengerer Chats auf den deterministischen Fallback
        heruntergezogen."""
        from app.api.routers.admin import normalize_models_document

        snapshot = cfg.get_chat_memory_models()
        try:
            cfg.apply_chat_memory_models({"grok": "grok-4.7"})
            self.assertEqual(cfg.get_chat_memory_model("grok"), "grok-4.7")
            # A migrated ID becomes its current model.
            cfg.apply_chat_memory_models({"grok": cfg.GROK_NO_REASONING_MODEL})
            self.assertEqual(cfg.get_chat_memory_model("grok"), "grok-4.3")
            # Provider ohne Eintrag behalten ihre Basis.
            self.assertEqual(
                cfg.get_chat_memory_model("openai"),
                cfg.CHAT_MEMORY_MODEL_BY_PROVIDER["openai"],
            )
            # Unbekanntes Modell / unbekannter Provider -> gueltiger Fallback.
            cfg.apply_chat_memory_models({"grok": "grok-does-not-exist"})
            self.assertIn(
                cfg.get_chat_memory_model("grok"), cfg.PROVIDERS["grok"].models
            )
            self.assertEqual(cfg.get_chat_memory_model("nope"), "")

            # Der Admin-Save normalisiert dasselbe Feld wie die Judges: eine
            # gueltige Wahl bleibt, eine ungueltige faellt in die Providerliste.
            base = {
                "openai": [cfg.DEFAULT_OPENAI_MODEL],
                "mistral": [cfg.DEFAULT_MISTRAL_MODEL],
                "anthropic": [cfg.DEFAULT_ANTHROPIC_MODEL],
                "gemini": [cfg.DEFAULT_GEMINI_MODEL],
                "deepseek": [cfg.DEFAULT_DEEPSEEK_MODEL],
                "grok": [cfg.DEFAULT_GROK_MODEL],
                "premium": [],
                "consensus": ["Gemini"],
            }
            normalized = normalize_models_document({
                **base,
                "chat_memory_models": {"openai": "gpt-does-not-exist"},
            })
            self.assertEqual(
                normalized["chat_memory_models"]["openai"], cfg.DEFAULT_OPENAI_MODEL
            )
            normalized = normalize_models_document({
                **base,
                "chat_memory_models": {"grok": cfg.DEFAULT_GROK_MODEL},
            })
            self.assertEqual(
                normalized["chat_memory_models"]["grok"], cfg.DEFAULT_GROK_MODEL
            )
        finally:
            cfg.apply_chat_memory_models(snapshot)

    def test_admin_template_exposes_the_chat_memory_selection(self):
        template = (ROOT / "templates" / "admin.html").read_text(encoding="utf-8")
        module = (ROOT / "static" / "js" / "admin.js").read_text(encoding="utf-8")
        self.assertIn("chatMemoryModelsContainer", template)
        self.assertIn("chat_memory_models: currentChatMemoryModels()", module)
        self.assertIn("data-chatmemory-provider", module)
        self.assertIn("renderChatMemorySelects();", module)

    def test_judge_engines_resolve_virtual_ids_to_their_api_model(self):
        """Judge-IDs sind interne IDs; der Request muss das API-Modell tragen.

        claude-haiku-4-5 heisst bei OpenRouter claude-haiku-4.5. Wurde die interne ID ungeprueft als api_model
        durchgereicht, quittierte der Provider das mit HTTP 400 "Model not
        found" und der komplette Differences-Schritt (und damit ein
        Publisher-Run) schlug fehl.
        """
        from app.services.llm import consensus_engine

        snapshot = cfg.get_judge_models()
        pro_snapshot = cfg.get_pro_judge_models()
        all_keys = {"OpenRouter": "key"}
        try:
            cfg.apply_judge_models({"anthropic": "claude-haiku-4-5"})
            cfg.apply_pro_judge_models({"anthropic": "claude-haiku-4-5"})
            expected = ("anthropic", "anthropic/claude-haiku-4.5", "claude-haiku-4-5")

            self.assertEqual(consensus_engine._standard_judge_engine("anthropic"), expected)
            self.assertEqual(consensus_engine._judge_engine("anthropic", "standard"), expected)
            self.assertEqual(consensus_engine._judge_engine("anthropic", "pro"), expected)

            # A migrated Grok judge ID resolves to the one Grok 4.3 entry.
            cfg.apply_judge_models({"grok": cfg.GROK_NO_REASONING_MODEL})
            self.assertEqual(consensus_engine._standard_judge_engine("grok"),
                             ("grok", "x-ai/grok-4.3", "grok-4.3"))

            # Jeder Attempt im Differences-Plan traegt ein echtes API-Modell.
            for (provider, api_model, _ref), _retry, _tier in (
                consensus_engine._differences_attempts(cfg.OPENAI_LUNA_MODEL, all_keys)
            ):
                with self.subTest(provider=provider, api_model=api_model):
                    self.assertNotIn(api_model, cfg.virtual_model_ids())
        finally:
            cfg.apply_judge_models(snapshot)
            cfg.apply_pro_judge_models(pro_snapshot)

    def test_grok_labels_name_the_model_not_a_reasoning_setting(self):
        """"Grok 4.3 · No reasoning" neben dem Reasoning-Menue (Max)."""
        for model_id in ("grok-4.3", cfg.GROK_NO_REASONING_MODEL, "grok-4.20-non-reasoning"):
            with self.subTest(model=model_id):
                self.assertEqual(cfg.get_model_label(model_id), "Grok 4.3")
        for model_id in ("grok-4.5", "grok-4.7"):
            with self.subTest(model=model_id):
                self.assertNotIn("reasoning", cfg.get_model_label(model_id).lower())
        self.assertEqual(cfg.get_model_label("grok-4.5"), "Grok 4.5")

    def test_unknown_allowed_style_ids_get_public_product_labels(self):
        self.assertEqual(cfg.get_model_label("mistral-medium-4"), "Mistral Medium 4")
        self.assertEqual(cfg.get_model_label("claude-haiku-4-5"), "Claude Haiku 4.5")
        self.assertEqual(cfg.get_model_label("gpt-5.1"), "GPT-5.1")

    def test_admin_meta_envelope_cannot_shadow_a_provider_list(self):
        """Die Familie "meta" (Muse) verlor ihre Modell-Liste an die Metadaten.

        Der Umschlag-Key muss ausserhalb des Provider-Namensraums liegen,
        sonst liefert der GET fuer diesen Provider ein dict statt einer Liste
        und die Admin-UI bricht beim ersten forEach ab.
        """
        self.assertNotIn(ADMIN_META_KEY, PROVIDER_KEYS)
        data = {provider: ["model-a"] for provider in PROVIDER_KEYS}
        data[ADMIN_META_KEY] = _admin_meta(data)
        for provider in PROVIDER_KEYS:
            self.assertIsInstance(data[provider], list, provider)

    def test_admin_meta_exposes_virtual_api_models(self):
        """Die UI muss zeigen koennen, was tatsaechlich beim Provider ankommt."""
        meta = _admin_meta({})
        self.assertEqual(meta["api_models"][cfg.DEFAULT_MISTRAL_MODEL], "mistralai/mistral-small-2603")
        self.assertNotIn(cfg.GROK_NO_REASONING_MODEL, meta["api_models"])

    def test_admin_meta_exposes_the_effective_reasoning_policy(self):
        data = {
            provider: list(config.models)
            for provider, config in cfg.PROVIDERS.items()
        }
        data["judge_models"] = cfg.get_judge_models()
        data["judge_models_pro"] = cfg.get_pro_judge_models()
        data["chat_memory_models"] = cfg.get_chat_memory_models()
        reasoning = _admin_meta(data)["reasoning"]

        kimi = reasoning["model_answers"]["kimi"][cfg.KIMI_BASE_MODEL]
        self.assertEqual(kimi["reasoning"], {"enabled": False})
        self.assertEqual(kimi["source"], "MODEL_REQUEST_CONFIG")
        self.assertNotIn("deep_think_answers", reasoning)
        openai_control = next(
            control for control in reasoning["controls"]
            if control["provider"] == "openai" and control["model"] == cfg.OPENAI_PRO_MODEL
        )
        self.assertNotIn("deep", openai_control["previews"]["existing"])
        self.assertEqual(
            openai_control["previews"]["existing"]["reasoning"], {"effort": "high"},
        )
        self.assertTrue(any(
            flow["name"] == "Answers with Reasoning on" for flow in reasoning["flows"]
        ))
        self.assertEqual(
            reasoning["judges"]["mistral"]["standard"]["reasoning"],
            {"effort": "none"},
        )
        # Die Chat-Memory laeuft ueber denselben _call_engine_text-Pfad wie die
        # Judges; ohne eigene Zeile behauptet das Panel Vollstaendigkeit, die es
        # nicht hat. Mistral zeigt die Provider-Ausnahme, GLM den Vorrang des
        # Modell-Overrides.
        self.assertEqual(
            reasoning["chat_memory"]["mistral"]["reasoning"],
            {"effort": "none"},
        )
        self.assertEqual(
            reasoning["chat_memory"]["mistral"]["source"], "judge_reasoning_effort"
        )
        self.assertEqual(
            reasoning["chat_memory"]["glm"]["source"], "MODEL_REQUEST_CONFIG"
        )
        self.assertIn("app/core/config.py", repr(reasoning["flows"]))

    def test_admin_meta_reports_provider_credentials_as_booleans_only(self):
        """Ein Provider ohne Server-Key faellt sonst still aus dem Lauf."""
        from unittest.mock import patch
        from app.api.routers import admin as admin_router

        with patch.object(
            admin_router.provider_transport,
            "developer_keys",
            return_value={"OpenRouter": "sk-secret-value"},
        ), patch.object(
            admin_router.provider_transport,
            "provider_available",
            side_effect=lambda provider, keys: provider == "openai",
        ):
            meta = _admin_meta({})

        credentials = meta["provider_credentials"]
        self.assertEqual(set(credentials), set(admin_router.PROVIDER_KEYS))
        self.assertIs(credentials["openai"], True)
        self.assertIs(credentials["deepseek"], False)
        self.assertNotIn("sk-secret-value", repr(meta))

    def test_admin_meta_stays_silent_when_the_credential_probe_fails(self):
        """Lieber keine Aussage als eine falsche Verfuegbarkeitsanzeige."""
        from unittest.mock import patch
        from app.api.routers import admin as admin_router

        with patch.object(
            admin_router.provider_transport,
            "developer_keys",
            side_effect=RuntimeError("credential store unavailable"),
        ):
            meta = _admin_meta({})

        self.assertEqual(meta["provider_credentials"], {})

    def test_admin_template_lists_premium_models_as_locked_instead_of_hiding(self):
        """Ausgeblendete Eintraege liessen die Liste unvollstaendig wirken."""
        module = (ROOT / "static" / "js" / "admin.js").read_text(encoding="utf-8")
        self.assertIn("function apiModelFor(model)", module)
        self.assertIn("function optionTextFor(model)", module)
        self.assertIn("' — Pro only'", module)
        # Der alte Filter hat Premium-Modelle aus den Free-Listen entfernt.
        self.assertNotIn("if (tier === 'free' && premium.has(model)) return;", module)
        self.assertNotIn("if (!definition.pro_only && premium.has(model)) return;", module)
        self.assertNotIn("if (!definition.pro_only && isLockedConsensusModel(model)) return;", module)

    def test_admin_template_has_tabs_and_no_deep_think_control(self):
        template = (ROOT / "templates" / "admin.html").read_text(encoding="utf-8")
        module = (ROOT / "static" / "js" / "admin.js").read_text(encoding="utf-8")
        css = (ROOT / "static" / "css" / "admin.css").read_text(encoding="utf-8")
        self.assertNotIn('deepThinkModelSelect', template)
        self.assertNotIn('Deep Think', template)
        self.assertNotIn('deep_think_model', module)
        self.assertNotIn('Deep Think', module)
        self.assertIn("['reasoning_max_tokens',", module)
        self.assertIn('judge_models: currentJudgeModels()', module)
        self.assertIn('judge_models_pro: currentProJudgeModels()', module)
        self.assertIn('judge_families: currentJudgeFamilies()', module)
        self.assertIn('judgeModelsContainer', template)
        self.assertIn('judgeFamiliesContainer', template)
        # Judges and engines are the Models page's advanced part; #consensus
        # still opens there.
        self.assertIn('id="tab-consensus" class="admin-tab-panel" data-page="models"', template)
        self.assertIn('data-tab="models"', template)
        self.assertIn("consensus: 'models'", module)
        self.assertIn('id="presetModelsContainer"', template)
        self.assertIn('preset_models: currentPresetModels()', module)
        self.assertIn('reasoningFlowOverview', template)
        self.assertIn('reasoningModelOverview', template)
        self.assertIn('function renderReasoningOverview()', module)
        self.assertIn('renderReasoningOverview();', module)
        self.assertIn('.admin-brand-mark { width: 22px; height: 22px;', css)
        self.assertIn('brand_mark("admin-brand-mark")', template)

    def test_consensus_preset_picker_applies_answers_and_pro_gates_thorough(self):
        module = (ROOT / "static" / "js" / "model-picker.js").read_text(encoding="utf-8")
        self.assertIn('preset.models?.[pref.provider]', module)
        self.assertIn('preset.consensus_model', module)
        self.assertIn('preset.pro_only && window.isUserPro !== true', module)
        self.assertIn(
            'setModelSelectionState(pref, !included, { persist: true });\n'
            '      markConsensusPresetCustom();',
            module,
        )
        self.assertIn('badge.textContent = "Pro"', module)
        self.assertIn('window.App.markConsensusPresetCustom', module)

    def test_empty_app_and_consensus_picker_css_prevent_overflow(self):
        base_css = (ROOT / "static" / "css" / "base.css").read_text(encoding="utf-8")
        picker_css = (ROOT / "static" / "css" / "components-model-picker.css").read_text(encoding="utf-8")
        self.assertIn("box-sizing: border-box;", base_css)
        self.assertIn("grid-template-columns: minmax(0, 1fr);", picker_css)
        self.assertIn("overflow-x: hidden;", picker_css)

    def test_index_no_longer_injects_a_deep_think_consensus_model(self):
        template = (ROOT / "templates" / "index.html").read_text(encoding="utf-8")
        bootstrap = (ROOT / "static" / "js" / "app-bootstrap.js").read_text(encoding="utf-8")
        module = (ROOT / "static" / "js" / "app-init.js").read_text(encoding="utf-8")
        self.assertNotIn("data-deep-think-model", template)
        self.assertNotIn("Deep Think", template)
        self.assertNotIn("DEEP_THINK_CONSENSUS_MODEL", bootstrap)
        self.assertNotIn("DEEP_THINK_CONSENSUS_MODEL", module)
        # One Reasoning switch for every tier, no Pro badge on its menu row.
        self.assertIn('id="reasoningToggle"', template)
        # No button of its own in the row: the level stands
        # beside the chat model in its chip, the switch in the (+) menu.
        self.assertNotIn('id="composerReasoningToggle"', template)
        row = template[template.index('for="reasoningToggle"'):]
        row = row[:row.index("</label>")]
        self.assertIn("Reasoning", row)
        self.assertNotIn("pro-badge", row)
        self.assertNotIn('showProFeatureModal("Deep Think")', module)

    def test_saved_preferences_are_not_overwritten_when_present(self):
        # applyTierDefaultModels lebt in static/js/model-picker.js. Der Guard
        # (gespeicherte Auswahl wird nicht von Tier-Defaults ueberschrieben)
        # muss dort erhalten bleiben; die Auswahl ist die Kontoeinstellung
        # compare_models.
        module = (ROOT / "static" / "js" / "model-picker.js").read_text(encoding="utf-8")
        apply_defaults = module.split("function applyTierDefaultModels", 1)[1].split("\n  }\n", 1)[0]
        self.assertIn("if (storedFamily(pref).model !== undefined) return;", apply_defaults)

    def test_watch_models_are_separate_for_free_and_pro(self):
        normalized = normalize_models_document({
            "openai": [cfg.DEFAULT_OPENAI_MODEL, cfg.OPENAI_PRO_MODEL],
            "mistral": [cfg.DEFAULT_MISTRAL_MODEL, cfg.MISTRAL_PRO_MODEL],
            "anthropic": [cfg.DEFAULT_ANTHROPIC_MODEL, cfg.ANTHROPIC_PRO_MODEL],
            "gemini": [cfg.DEFAULT_GEMINI_MODEL],
            "deepseek": [cfg.DEEPSEEK_FLASH_MODEL],
            "grok": [cfg.DEFAULT_GROK_MODEL],
            "premium": [cfg.OPENAI_PRO_MODEL, cfg.MISTRAL_PRO_MODEL, cfg.ANTHROPIC_PRO_MODEL],
            "watch_models": {
                "free": {
                    "openai": cfg.DEFAULT_OPENAI_MODEL,
                    "mistral": cfg.DEFAULT_MISTRAL_MODEL,
                    "anthropic": cfg.ANTHROPIC_PRO_MODEL,
                },
                "pro": {
                    "openai": cfg.OPENAI_PRO_MODEL,
                    "mistral": cfg.MISTRAL_PRO_MODEL,
                    "anthropic": cfg.ANTHROPIC_PRO_MODEL,
                },
            },
            "watch_consensus_models": {
                "free": "OpenAI-Pro",
                "pro": "Gemini-Pro",
            },
        })
        self.assertEqual(set(normalized["watch_models"]["free"]), {"openai", "mistral"})
        self.assertEqual(len(normalized["watch_models"]["pro"]), 3)
        self.assertEqual(normalized["watch_consensus_models"]["free"], "OpenAI")
        self.assertEqual(normalized["watch_consensus_models"]["pro"], "Gemini-Pro")

        snapshot = {tier: dict(models) for tier, models in cfg.WATCH_MODELS_BY_TIER.items()}
        consensus_snapshot = dict(cfg.WATCH_CONSENSUS_MODELS_BY_TIER)
        try:
            cfg.apply_watch_models(normalized["watch_models"])
            cfg.apply_watch_consensus_models(normalized["watch_consensus_models"])
            self.assertEqual(cfg.get_watch_models(False), normalized["watch_models"]["free"])
            self.assertEqual(cfg.get_watch_models(True), normalized["watch_models"]["pro"])
            self.assertEqual(cfg.get_watch_consensus_model(False), "OpenAI")
            self.assertEqual(cfg.get_watch_consensus_model(True), "Gemini-Pro")
        finally:
            for tier, models in snapshot.items():
                cfg.WATCH_MODELS_BY_TIER[tier].clear()
                cfg.WATCH_MODELS_BY_TIER[tier].update(models)
            cfg.WATCH_CONSENSUS_MODELS_BY_TIER.clear()
            cfg.WATCH_CONSENSUS_MODELS_BY_TIER.update(consensus_snapshot)

    def test_admin_model_rows_have_order_and_default_controls(self):
        module = (ROOT / "static" / "js" / "admin.js").read_text(encoding="utf-8")
        self.assertIn("default-radio", module)
        self.assertIn("moveRow(row", module)
        self.assertIn("data.defaults[p] = modelName", module)

    def test_admin_model_rows_have_separate_premium_and_consensus_toggles(self):
        module = (ROOT / "static" / "js" / "admin.js").read_text(encoding="utf-8")
        self.assertIn("premium-checkbox", module)
        self.assertIn("consensus-checkbox", module)
        self.assertIn("addConsensusValue(modelName)", module)
        self.assertIn("moveConsensusRow", module)
        self.assertIn("consensusListValues()", module)
        self.assertIn("globalModelsData.consensus", module)

    def test_admin_exposes_free_and_pro_watch_model_config(self):
        template = (ROOT / "templates" / "admin.html").read_text(encoding="utf-8")
        module = (ROOT / "static" / "js" / "admin.js").read_text(encoding="utf-8")
        self.assertIn('id="watchModelConfig"', template)
        self.assertIn("Plus deliberately uses the same model profile as Free", template)
        self.assertIn("Free / Plus Watch", module)
        self.assertIn("watch_models: { free: {}, pro: {} }", module)
        self.assertIn("watch_consensus_models: { free: '', pro: '' }", module)
        self.assertIn("data.watch_models[select.dataset.watchTier]", module)
        self.assertIn("select.dataset.watchConsensusTier", module)

    def test_provider_errors_are_structured_without_fallback_response(self):
        response = source_response({
            "text": "",
            "sources": [],
            "error": "OpenAI could not complete this request. Please try again later.",
            "error_code": "provider_request_failed",
        })
        self.assertEqual(response["response"], "")
        self.assertIn("could not complete", response["error"])
        self.assertEqual(response["error_code"], "provider_request_failed")
        self.assertNotIn("error_detail", response)

    def test_question_validation_rejects_empty_input(self):
        for question in (None, "", "   "):
            with self.subTest(question=question):
                with self.assertRaises(HTTPException) as exc:
                    validate_question_word_limit(question, tier="free", deep_search=False)
                self.assertEqual(exc.exception.status_code, 400)

    def test_boolean_flag_parser_is_whitespace_tolerant(self):
        self.assertTrue(parse_boolean_flag(" true "))
        self.assertFalse(parse_boolean_flag("false"))
        self.assertFalse(parse_boolean_flag(None))
