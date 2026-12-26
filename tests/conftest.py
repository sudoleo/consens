import os
import sys
from collections import Counter
from pathlib import Path

import pytest

from shards import files_of_shard, parse_shard, weights


def _isolate_from_local_configuration():
    """The unit suite must pass identically with and without a local .env.

    load_dotenv() searches upward from the calling file, so even a worktree
    under .claude/worktrees/ silently picked up the main checkout's .env. No
    test may read it (also not through a script that loads it on import), and
    every key documented in .env.example starts unset, whatever the shell or
    CI exports. Tests that need a value set it themselves via monkeypatch."""
    if "app.core.config" in sys.modules or "main" in sys.modules:
        raise RuntimeError("tests/conftest.py must isolate the environment before the app is imported")
    import dotenv

    dotenv.load_dotenv = lambda *args, **kwargs: False
    example = Path(__file__).resolve().parent.parent / ".env.example"
    for line in example.read_text(encoding="utf-8").splitlines():
        key, separator, _ = line.strip().partition("=")
        if separator and not key.startswith("#") and key != "UNIT_TEST_MODE":
            os.environ.pop(key, None)


# Die Playwright-E2E-Suite (tests/e2e/) braucht einen Chromium-Browser und
# startet einen eigenen uvicorn-Server; sie darf die schnelle Backend-Baseline
# ("python -m pytest tests") nicht mit einsammeln. Lauf nur mit RUN_E2E=1
# (siehe tests/e2e/README.md).
if os.environ.get("RUN_E2E") != "1":
    # The regular suite uses in-memory repository fakes and must be collectable
    # on a clean CI checkout without the gitignored production credential.
    os.environ.setdefault("UNIT_TEST_MODE", "1")
    collect_ignore = ["e2e"]
    _isolate_from_local_configuration()


def pytest_collection_modifyitems(config, items):
    """TEST_SHARD=<shard>/<count> keeps the files of one CI job."""
    shard = os.environ.get("TEST_SHARD")
    if not shard:
        return
    index, count = parse_shard(shard)
    file_of = lambda item: item.nodeid.split("::", 1)[0]
    mine = files_of_shard(weights(Counter(map(file_of, items))), index, count)
    dropped = [item for item in items if file_of(item) not in mine]
    if dropped:
        config.hook.pytest_deselected(items=dropped)
        items[:] = [item for item in items if file_of(item) in mine]


@pytest.fixture(autouse=True)
def _no_real_telegram_alerts(monkeypatch):
    """main.py laedt die lokale .env; mit einem echten Bot-Token darf ein Test,
    der einen Fehlerpfad uebt, nie eine echte Telegram-Nachricht ausloesen.
    Tests, die den Versand pruefen, setzen den Token selbst (und mocken HTTP)."""
    from app.services import telegram_notifier

    monkeypatch.delenv("TELEGRAM_BOT_TOKEN", raising=False)
    telegram_notifier.reset_critical_state()


@pytest.fixture(autouse=True)
def _accounts_agreed_to_the_ai_providers(monkeypatch, request):
    """Every test account agreed once that its questions go to the AI
    providers (security.has_ai_consent). Unit fakes have
    no users/{uid} document; without this seam every run would be refused.
    Tests of the consent itself are marked ``real_ai_consent``."""
    if request.node.get_closest_marker("real_ai_consent"):
        return
    from app.core import security

    monkeypatch.setattr(security, "has_ai_consent", lambda uid: True)


@pytest.fixture(autouse=True)
def _consensus_watches_as_before(monkeypatch):
    """The Consensus Watches are archived in production
    (cfg.consensus_watches_archived); their pipeline's tests still run it.
    Tests of the archive turn it on themselves."""
    from app.core import config as cfg

    monkeypatch.setitem(cfg.LIMITS, "consensus_watches_archived", 0)


@pytest.fixture(autouse=True)
def _no_workspace_provisioning(monkeypatch):
    """A new account's first message to the agent makes its workspace in the
    background (agent_workspace.provision). The suite's fake VMs count their
    calls, so it runs only where a test turns it on (test_agent_workspace.py).
    The starts' estimates (agent_workspace.start_until) begin empty and the
    setup locks new, also after a test whose view, warm-up or start still
    ran on a thread of its own when it ended (every test's account is UID).
    No VM begins marked unresponsive (agent_vm.mark_unresponsive) either,
    no later probe of an earlier test runs into this one (agent_vm.watch),
    and no account restored itself before (agent_workspace.heal_later).
    No VM counts as reached or up to date from an earlier test
    (agent_vm.reached_within, agent_workspace._ready), and no account was
    warmed before (agent_workspace.warm_later).
    The workspace's kit (agent_workspace.kit_later) is off the same way: it
    runs commands of its own after a message, and no account's is done yet."""
    monkeypatch.setenv("AGENT_WORKSPACE_PROVISION", "off")
    monkeypatch.setenv("AGENT_WORKSPACE_KIT", "off")
    from app.services import agent_vm, agent_workspace
    agent_workspace._starts.clear()
    agent_workspace._setup_locks.clear()
    agent_workspace._ready.clear()
    with agent_workspace._kits_lock:
        agent_workspace._kits.clear()
        agent_workspace._kits_running.clear()
    with agent_vm._contact_lock:
        agent_vm._contact.clear()
        agent_vm._lost.clear()
        agent_vm._unresponsive.clear()
        agent_vm._probe_began.clear()
        agent_vm._probes.clear()
        for timer in agent_vm._watches.values():
            timer.cancel()
        agent_vm._watches.clear()
    with agent_workspace._heals_lock:
        agent_workspace._heals.clear()
        agent_workspace._healing.clear()
    with agent_workspace._warms_lock:
        agent_workspace._warms.clear()


@pytest.fixture(autouse=True)
def _no_real_link_checks(monkeypatch):
    """A fixed agent answer's links are opened once (agent_answer_links):
    never over the network here, every link "unknown". Tests of the check
    give their own."""
    from app.services import agent_answer_links

    async def unknown(url, **kwargs):
        return None
    monkeypatch.setattr(agent_answer_links, "link_gone", unknown)


# Models the suite runs on that the code's lists no longer carry. Claude Haiku
# 4.5 is the only model with client tools (agent_policy.supports_client_tools)
# and one of few with a tested delegation entry in the catalog; the agent
# mechanics tests and their shared helpers drive it as chat and comparison
# model.
SUITE_ONLY_MODELS = {"anthropic": ("claude-haiku-4-5",)}


@pytest.fixture(autouse=True)
def model_lists():
    """Adds SUITE_ONLY_MODELS, and afterwards puts every family's model list
    back as the test found it: a test that widens a list (the benchmark's
    pins, benchmark.config.register_pins) must not hand that to the next
    test in the same worker."""
    import app.core.config as cfg

    before = {key: set(provider.models) for key, provider in cfg.PROVIDERS.items()}
    all_allowed = cfg.ALL_ALLOWED_MODELS
    for key, models in SUITE_ONLY_MODELS.items():
        cfg.PROVIDERS[key].models.update(models)
    cfg.ALL_ALLOWED_MODELS = cfg._all_allowed_models()
    cfg.rebuild_model_configs()
    yield
    for key, provider in cfg.PROVIDERS.items():
        cfg._replace_set(provider.models, before[key])
    cfg.ALL_ALLOWED_MODELS = all_allowed
    cfg.rebuild_model_configs()


@pytest.fixture
def deepseek_default_agent(monkeypatch):
    """Agent mechanics tests (costs, replay, ordering) were written against
    DeepSeek V4.1 Flash as the chat model and keep it pinned; the real default
    (Muse Ember 1.1) has its own test in test_agent_default_model.py."""
    from app.services.llm import agent_client
    # Without it the operator's model runs whatever names none.
    monkeypatch.setattr(agent_client, "CHAT_DEFAULT_MODEL", "")
    monkeypatch.setenv("AGENT_MODEL", "deepseek/deepseek-v4.1-flash")


# $1.15 per million tokens is one micro-euro per token
# (agent_budget_config.NANO_USD_PER_MICRO_EUR); a search costs $0.000001.
FLAT_PRICE = "0.00000115"


@pytest.fixture(autouse=True)
def flat_agent_prices(request, monkeypatch):
    """The daily account counts micro-euros. Agent tests run
    whole loops against the suite's allowance (250,000, see below) and were
    written in tokens: reservations shrinking to fit, waiting siblings,
    overdrafts, long runs. At one flat price for input, cached input, cache
    writes and output every catalog model costs one micro-euro per token, so
    their arithmetic holds and no catalog price update moves them. Tests of
    real prices carry ``@pytest.mark.real_prices`` (and explicit models:
    test_agent_euro_account.py, test_usage_meter.py)."""
    if request.node.get_closest_marker("real_prices"):
        return
    from app.services.llm import agent_model_metadata
    real = agent_model_metadata.snapshot

    def flat():
        catalog = real()
        for entry in catalog.values():
            entry["pricing"] = {**entry.get("pricing", {}), "prompt": FLAT_PRICE, "completion": FLAT_PRICE,
                                "input_cache_read": FLAT_PRICE, "input_cache_write": FLAT_PRICE,
                                "web_search": "0.000001"}
        return catalog

    monkeypatch.setattr(agent_model_metadata, "snapshot", flat)
    # Models without a search price of their own reserve Exa's ($0.007): next
    # to nothing here too, as searches cost no tokens in those tests.
    from app.services import agent_costs
    from app.services.llm import agent_client
    for module in (agent_costs, agent_client):
        monkeypatch.setattr(module, "search_cost_nanos", lambda model: 1_000)


@pytest.fixture(autouse=True)
def _fresh_agent_background(monkeypatch):
    """Each test gets its own Agent run registry: a lifespan test drains the
    process-wide one (shutdown refuses new turns), which must not leak.

    A run that outlives its test would call the next test's fake model, and
    that test would then count a call it never made."""
    import sys
    from app.services import agent_background as module
    runs = module.AgentBackgroundRuns()
    monkeypatch.setattr(module, "agent_background", runs)
    for name in ("app.api.routers.agent", "main"):
        if name in sys.modules and hasattr(sys.modules[name], "agent_background"):
            monkeypatch.setattr(sys.modules[name], "agent_background", runs)
    yield runs
    left = [run.turn_id for run in list(runs._runs.values()) if not run.finished.wait(10)]
    assert not left, "this test ended while its Agent run was still going"


@pytest.fixture(autouse=True)
def _no_local_google_configuration(monkeypatch):
    """A local .env may switch Google on for manual testing; the suite starts
    without it, and Google tests configure exactly what they exercise."""
    for key in ("GOOGLE_INTEGRATIONS_ENABLED", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI",
                "GOOGLE_TOKEN_KEYS", "GOOGLE_PICKER_API_KEY", "GOOGLE_PROJECT_NUMBER", "GOOGLE_WRITES_ENABLED",
                "GOOGLE_TEST_USERS", "GOOGLE_ALLOWED_MODEL_IDS", "GOOGLE_ALLOWED_PROVIDERS"):
        monkeypatch.delenv(key, raising=False)


@pytest.fixture(autouse=True)
def _default_prompt_configuration(monkeypatch):
    """Default prompt reads must not contact Firestore in the unit suite."""
    from types import SimpleNamespace
    from app.services import prompt_config

    class EmptyConfigDb:
        def collection(self, _name):
            return self

        def document(self, _name):
            return self

        def get(self, **_kwargs):
            return SimpleNamespace(exists=False)

    monkeypatch.setattr(prompt_config, "_runtime_store", prompt_config.PromptConfigStore(EmptyConfigDb()))


@pytest.fixture(autouse=True)
def _default_token_account_tier(monkeypatch):
    """The shared token account reads tier and admin role per account.

    Unit fakes have no users/{uid} document; without this seam every ledger
    read would wait for the closed loopback endpoint. Agent tests run as Pro
    (premium models are Pro/Admin only); tier-specific tests patch these themselves.
    Routes pass their already resolved tier, so only the role is read there.
    """
    from app.services import agent_budget_config, agent_quota

    monkeypatch.setattr(agent_quota, "_stored_tier", lambda uid: "pro")
    monkeypatch.setattr(agent_quota, "_admin_role", lambda uid: False)
    # The Agent suites were calibrated against the historic 250,000-token
    # Agent allowance; the shared account's production defaults are larger
    # (agent_budget_config.DEFAULT_TIER_LIMITS). Tests that care about the
    # real defaults read them from the module, not from this value.
    for tier in ("pro", "admin"):
        monkeypatch.setitem(agent_budget_config.DEFAULT_TIER_LIMITS, tier, 250_000)


@pytest.fixture(autouse=True)
def _sidebar_inbox_closed(monkeypatch):
    """Who has the inbox is asked in the database; its own tests open it with
    INBOX_ACCESS=all."""
    if os.environ.get("RUN_E2E") == "1":
        return
    from app.services import chat_inbox

    monkeypatch.setattr(chat_inbox, "is_user_admin", lambda uid: False)


@pytest.fixture(autouse=True)
def _fresh_token_account_read_throttles():
    """agent_quota remembers per process which extra reads found nothing.
    Keyed by id(db), a later test's fake could inherit an earlier one's."""
    from app.services import agent_quota, chat_store

    agent_quota._quiet_until.clear()
    # The chat-counter memo too (chat_store._counted).
    chat_store._COUNTED_OWNERS.clear()
    yield
    agent_quota._quiet_until.clear()
    chat_store._COUNTED_OWNERS.clear()


@pytest.fixture(autouse=True)
def _neutral_user_memory_profile():
    """Jeder authentifizierte /ask_* liest das User-Memory-Profil.

    Ohne diesen Ersatz liefe der Read gegen den geschlossenen Loopback-Endpunkt
    aus UNIT_TEST_MODE und jeder /ask_*-Test wartete das Firestore-Budget ab.
    Der Default ist ein leeres Profil. tests/test_user_memory.py setzt bewusst
    eigene Stubs darueber."""
    from app.api.routers import chat as chat_router
    from app.services.user_memory import empty_profile

    class _EmptyProfileRepository:
        def get(self, uid):
            return empty_profile()

    original = chat_router.user_memory_repository
    chat_router.user_memory_repository = _EmptyProfileRepository()
    yield
    chat_router.user_memory_repository = original


@pytest.fixture(autouse=True)
def _clear_rendered_topic_pages():
    """Gerenderte Topic-Seiten, der Hub und die Verläufe öffentlicher Topic-
    und Watch-Seiten leben im Prozess -- ohne Reset saehe ein Test die Seite
    oder den Verlauf aus dem Speicher des vorigen (gleiche IDs, andere Fakes)."""
    from app.api.routers import share as share_router
    from app.api.routers import topics as topics_router

    topics_router.invalidate_topic_pages()
    share_router._watch_histories.clear()
    yield
    topics_router.invalidate_topic_pages()
    share_router._watch_histories.clear()
