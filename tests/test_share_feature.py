import unittest
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Event
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.core.config as cfg
from app.core.rate_limit import limiter
from app.api.routers import share as share_router
from app.api.routers import admin as admin_router
from app.services import share_snapshots as snapshots
from app.services.share_snapshots import ShareError
from app.services.public_markdown import (
    render_public_markdown,
    markdown_to_plaintext,
    source_host,
    source_site_name,
)


def icon_file(url):
    """Logo file name of a content-hashed /static URL."""
    return url.split("?", 1)[0].rsplit("/", 1)[-1]


# --- Minimaler Firestore-Fake (nur was share_snapshots braucht) ---

class FakeSnap:
    def __init__(self, data):
        self._data = data

    @property
    def exists(self):
        return self._data is not None

    def to_dict(self):
        return dict(self._data) if self._data is not None else None


class FakeDocRef:
    def __init__(self, store, key, db=None, path=()):
        self._store = store
        self._key = key
        self._db = db
        self._path = tuple(path) + (key,)

    @property
    def id(self):
        return self._key

    def get(self, transaction=None, **kwargs):
        return FakeSnap(self._store.get(self._key))

    def set(self, data):
        self._store[self._key] = dict(data)

    def update(self, data):
        self._store[self._key].update(data)

    def delete(self):
        self._store.pop(self._key, None)

    def collection(self, name):
        return FakeCollection(
            self._db.stores["/".join((*self._path, name))],
            db=self._db,
            path=(*self._path, name),
        )


class FakeQueryDoc:
    def __init__(self, store, key, db=None, path=()):
        self.id = key
        self._store = store
        self.reference = FakeDocRef(store, key, db=db, path=path)

    def to_dict(self):
        return dict(self._store[self.id])


class FakeQuery:
    def __init__(self, store, field, op, value, max_items=None, db=None, path=()):
        self._store = store
        self._field = field
        self._op = op
        self._value = value
        self._max_items = max_items
        self._db = db
        self._path = tuple(path)

    def limit(self, n):
        return FakeQuery(
            self._store, self._field, self._op, self._value, n,
            db=self._db, path=self._path,
        )

    def select(self, fields):
        self._fields = fields
        return self

    def _matches(self, data):
        if self._field is None:
            return True
        actual = data.get(self._field)
        if self._op == "<":
            try:
                return actual is not None and actual < self._value
            except TypeError:
                return False
        if self._op == "in":
            return actual in self._value
        return actual == self._value

    def stream(self):
        fields = getattr(self, "_fields", None)
        self._db.queries.append((self._path, self._op, self._value, fields))
        emitted = 0
        for key, data in list(self._store.items()):
            if not self._matches(data):
                continue
            store = self._store if fields is None else {key: {k: data[k] for k in fields if k in data}}
            yield FakeQueryDoc(store, key, db=self._db, path=self._path)
            emitted += 1
            if self._max_items is not None and emitted >= self._max_items:
                break


class FakeCollection:
    def __init__(self, store, db=None, path=()):
        self._store = store
        self._db = db
        self._path = tuple(path)

    def document(self, doc_id):
        return FakeDocRef(self._store, doc_id, db=self._db, path=self._path)

    def where(self, field, op, value):
        return FakeQuery(
            self._store, field, op, value, db=self._db, path=self._path
        )

    def limit(self, n):
        return FakeQuery(
            self._store, None, None, None, n, db=self._db, path=self._path
        )

    def stream(self):
        return FakeQuery(
            self._store, None, None, None, db=self._db, path=self._path
        ).stream()


class FakeDb:
    def __init__(self):
        self.stores = defaultdict(dict)
        self.queries = []
        self.fail_transaction_after_staged_writes = None

    def collection(self, name):
        return FakeCollection(self.stores[name], db=self, path=(name,))

    def run_transaction(self, operation):
        transaction = FakeTransaction(self)
        result = operation(transaction)
        transaction.commit()
        return result


class FakeTransaction:
    def __init__(self, db):
        self.db = db
        self.operations = []

    def _stage(self, operation, ref, data):
        self.operations.append((operation, ref, data))
        fail_after = self.db.fail_transaction_after_staged_writes
        if fail_after is not None and len(self.operations) >= fail_after:
            raise RuntimeError("injected transaction failure")

    def set(self, ref, data):
        self._stage("set", ref, dict(data))

    def update(self, ref, data):
        self._stage("update", ref, dict(data))

    def delete(self, ref):
        self._stage("delete", ref, None)

    def commit(self):
        for operation, ref, data in self.operations:
            if operation == "set":
                ref.set(data)
            elif operation == "update":
                ref.update(data)
            else:
                ref.delete()


def make_pending(uid="user-1", **overrides):
    pending = {
        "schema_version": 1,
        "owner_uid": uid,
        "question": "Wie funktioniert Photosynthese in Pflanzen?",
        "consensus_md": "Photosynthese wandelt Licht in Energie um. [S1]",
        "differences_data": {"claims": [], "differences": [], "best_model": "", "models_compared": []},
        "differences_text": "No differences found.",
        "sources": [{"id": "S1", "title": "Quelle", "url": "https://example.org/a", "provider": "web"}],
        "included_models": ["OpenAI: gpt-test", "Google Gemini"],
        "consensus_model": "Anthropic",
        "answered_at": "2026-06-11T10:00:00+00:00",
        "expires_at": datetime.now(timezone.utc) + timedelta(hours=12),
    }
    pending.update(overrides)
    return pending


class SlugAndIdTests(unittest.TestCase):
    def test_slugify_handles_umlauts_and_punctuation(self):
        self.assertEqual(
            snapshots.slugify_question("Wie funktioniert Photosynthese?"),
            "wie-funktioniert-photosynthese",
        )
        self.assertEqual(snapshots.slugify_question("Größe & Ökonomie!"), "groesse-oekonomie")

    def test_slugify_truncates_at_word_boundary(self):
        slug = snapshots.slugify_question("wort " * 40)
        self.assertLessEqual(len(slug), snapshots.MAX_SLUG_CHARS)
        self.assertFalse(slug.endswith("-"))

    def test_slugify_fallback_for_empty_input(self):
        self.assertEqual(snapshots.slugify_question("???"), "consensus")
        self.assertEqual(snapshots.slugify_question(None), "consensus")

    def test_generate_share_id_charset_and_uniqueness(self):
        ids = {snapshots.generate_share_id() for _ in range(500)}
        self.assertEqual(len(ids), 500)
        for share_id in ids:
            self.assertTrue(snapshots.is_valid_share_id(share_id))
            self.assertNotIn("-", share_id)

    def test_is_valid_share_id_rejects_bad_input(self):
        self.assertFalse(snapshots.is_valid_share_id("short"))
        self.assertFalse(snapshots.is_valid_share_id("x" * 17))
        self.assertFalse(snapshots.is_valid_share_id("abc_def-ghi*jkl0"))
        self.assertFalse(snapshots.is_valid_share_id(None))

    def test_split_slug_id(self):
        self.assertEqual(snapshots.split_slug_id("mein-slug-abc123"), ("mein-slug", "abc123"))
        self.assertEqual(snapshots.split_slug_id("abc123"), ("", "abc123"))

    def test_question_hash_normalizes(self):
        self.assertEqual(
            snapshots.question_hash("  Was ist KI? "),
            snapshots.question_hash("was ist ki"),
        )


class SanitizerTests(unittest.TestCase):
    def test_sources_drop_non_http_and_dedupe(self):
        result = snapshots.sanitize_sources({
            "OpenAI": [
                {"id": "S2", "title": "B", "url": "https://example.org/b"},
                {"id": "S9", "title": "Evil", "url": "javascript:alert(1)"},
                {"id": "S4", "title": "Dup", "url": "https://example.org/b/"},
            ],
            "Gemini": [{"id": "s1", "title": "A", "url": "https://example.org/a"}],
        })
        self.assertEqual([s["id"] for s in result], ["S1", "S2", "S4"])
        self.assertTrue(all(s["url"].startswith("https://") for s in result))

    def test_sources_preserve_all_entries_beyond_legacy_count_cap(self):
        many = [{"id": "S%d" % i, "url": "https://example.org/%d" % i} for i in range(80)]
        self.assertEqual(len(snapshots.sanitize_sources(many)), 80)

    def test_differences_whitelist(self):
        data = {
            "claims": [{"anchor": "x" * 800, "agree": ["OpenAI", 42], "dissent": [{"model": "Grok", "quote": "q", "target": "t" * 300, "secret": "drop"}, {"model": "Gemini", "quote": "r", "target": ""}], "sentence_id": 7, "anchor_occurrence": 1}],
            "differences": [
                {"claim": "c", "consensus_anchor": "the stored sentence", "type": "contradiction", "severity": "major", "positions": [{"stance": "s", "models": ["Grok"], "quote": "q", "in_answer": True}, {"stance": "t", "models": ["OpenAI"], "quote": "r", "in_answer": "yes"}], "verify": "v", "sentence_id": 7, "anchor_occurrence": 1},
                {"claim": "no positions", "positions": []},
            ],
            "best_model": "OpenAI",
            "models_compared": ["OpenAI", "Grok"],
            "agreement": {"score": 64, "level": "partially", "model_count": 2,
                          "major_contradictions": 1, "minor_contradictions": 0,
                          "emphases": 0, "internal_debug": "drop"},
            "internal_cost": 1.23,
        }
        result = snapshots.sanitize_differences_data(data)
        self.assertNotIn("internal_cost", result)
        self.assertEqual(len(result["claims"][0]["anchor"]), 500)
        self.assertEqual(result["claims"][0]["agree"], ["OpenAI"])
        self.assertNotIn("secret", result["claims"][0]["dissent"][0])
        # The disputed words of the sentence survive, capped; an empty one is left out.
        self.assertEqual(result["claims"][0]["dissent"][0]["target"], "t" * 200)
        self.assertNotIn("target", result["claims"][0]["dissent"][1])
        self.assertEqual(result["claims"][0]["sentence_id"], 7)
        self.assertEqual(result["claims"][0]["anchor_occurrence"], 1)
        self.assertEqual(len(result["differences"]), 1)
        self.assertEqual(result["differences"][0]["severity"], "major")
        self.assertEqual(result["differences"][0]["consensus_anchor"], "the stored sentence")
        self.assertEqual(result["differences"][0]["sentence_id"], 7)
        self.assertEqual(result["differences"][0]["anchor_occurrence"], 1)
        # The side the answer takes survives; anything but True does not.
        self.assertEqual([p.get("in_answer") for p in result["differences"][0]["positions"]], [True, None])
        self.assertEqual(result["agreement"], {
            "score": 64, "level": "partially", "model_count": 2,
            "major_contradictions": 1, "minor_contradictions": 0, "emphases": 0,
        })
        self.assertIsNone(snapshots.sanitize_differences_data("not a dict"))

    def test_judges_are_whitelisted(self):
        result = snapshots.sanitize_differences_data({
            "claims": [], "differences": [], "best_model": "", "models_compared": [],
            "judges": {
                "differences": {"provider": "Gemini", "model": "gemini-x", "tier": "pro", "cost": "drop"},
                "adjudicator": "not a dict",
                "unknown_role": {"provider": "X"},
            },
        })
        self.assertEqual(result["judges"], {
            "differences": {"provider": "Gemini", "model": "gemini-x", "tier": "pro"},
        })
        # Ohne verwertbare Judge-Einträge fehlt das Feld komplett.
        result = snapshots.sanitize_differences_data({
            "claims": [], "differences": [], "best_model": "", "models_compared": [],
            "judges": {"differences": {"model": "no provider"}},
        })
        self.assertNotIn("judges", result)

    def test_resolution_is_whitelisted(self):
        diff = {
            "claim": "c", "type": "contradiction", "severity": "major",
            "positions": [{"stance": "s", "models": ["Grok"], "quote": "q"}],
            "resolution": {
                "outcome": "resolved",
                "results": [
                    {"model": "Grok", "decision": "revise", "position": "p" * 900,
                     "reason": "r", "internal": "drop"},
                    {"model": "OpenAI", "decision": "shrug", "position": "p", "reason": "r"},
                    "not a dict",
                ],
                "extra": "drop",
            },
        }
        result = snapshots.sanitize_differences_data(
            {"claims": [], "differences": [diff], "best_model": "", "models_compared": []}
        )
        resolution = result["differences"][0]["resolution"]
        self.assertEqual(resolution["outcome"], "resolved")
        self.assertNotIn("extra", resolution)
        self.assertEqual(len(resolution["results"]), 2)
        self.assertEqual(len(resolution["results"][0]["position"]), 500)
        self.assertNotIn("internal", resolution["results"][0])
        # Unbekannte Decision wird konservativ zu "error".
        self.assertEqual(resolution["results"][1]["decision"], "error")

    def test_invalid_resolution_is_dropped(self):
        base = {
            "claim": "c", "type": "contradiction", "severity": "major",
            "positions": [{"stance": "s", "models": ["Grok"], "quote": "q"}],
        }
        for bad in ({"outcome": "nonsense", "results": [{"model": "Grok", "decision": "revise"}]},
                    {"outcome": "resolved", "results": []},
                    "not a dict", None):
            diff = dict(base, resolution=bad)
            result = snapshots.sanitize_differences_data(
                {"claims": [], "differences": [diff], "best_model": "", "models_compared": []}
            )
            self.assertNotIn("resolution", result["differences"][0])

    def test_agreement_score_is_clamped(self):
        result = snapshots.sanitize_differences_data({
            "claims": [], "differences": [], "best_model": "",
            "models_compared": [],
            "agreement": {"score": 999, "level": "x" * 80, "model_count": -3,
                          "major_contradictions": "NaN"},
        })
        self.assertEqual(result["agreement"]["score"], 100)
        self.assertEqual(result["agreement"]["model_count"], 0)
        self.assertEqual(result["agreement"]["major_contradictions"], 0)
        self.assertEqual(len(result["agreement"]["level"]), 20)

    def test_included_models_order_and_labels(self):
        result = snapshots.build_included_models(
            ["Grok", "OpenAI", "Anthropic"],
            {"OpenAI": "gpt-test", "Grok": "", "Unknown": "x", "Anthropic": 42},
        )
        self.assertEqual(result, ["OpenAI: gpt-test", "Anthropic Claude", "Grok"])

    def test_model_labels_only_for_included_providers(self):
        labels = snapshots.sanitize_model_labels(
            {"OpenAI": "gpt-test", "Gemini": "gemini-test", "Mistral": "mistral-test",
             "FooAI": "kein echter Provider"},
            included_providers=["OpenAI", "Gemini", "FooAI"],
        )
        self.assertEqual(labels, {"OpenAI": "gpt-test", "Gemini": "gemini-test"})

    def test_model_labels_charset_and_length_fallback(self):
        labels = snapshots.sanitize_model_labels({
            "OpenAI": "gpt-5, FakeModel: evil",   # Komma könnte Zitation fälschen
            "Gemini": "x" * 100,                  # zu lang
            "Mistral": "<script>x</script>",      # unzulässige Zeichen
            "Grok": "Grok 4.2 (Beta)",
        }, included_providers=snapshots.PROVIDER_ORDER)
        self.assertEqual(labels, {"Grok": "Grok 4.2 (Beta)"})
        # Provider-Fallback greift in build_included_models:
        result = snapshots.build_included_models(["OpenAI", "Grok"], {"OpenAI": "bad,label"})
        self.assertEqual(result, ["OpenAI", "Grok"])

    def test_model_labels_strip_badge_suffix(self):
        labels = snapshots.sanitize_model_labels({
            "OpenAI": "GPT-5.1 · New",
            "Gemini": "Gemini 2.5 Flash • Pro",
            "Grok": "Grok 4.2",
        }, included_providers=snapshots.PROVIDER_ORDER)
        self.assertEqual(labels, {
            "OpenAI": "GPT-5.1",
            "Gemini": "Gemini 2.5 Flash",
            "Grok": "Grok 4.2",
        })
        result = snapshots.build_included_models(
            ["OpenAI", "Gemini"],
            {"OpenAI": "GPT-5.1 · New", "Gemini": "Gemini 2.5 Flash • Pro"},
        )
        self.assertEqual(result, ["OpenAI: GPT-5.1", "Google Gemini: Gemini 2.5 Flash"])

    def test_consulted_models_view_maps_icon_and_model(self):
        view = snapshots.consulted_models_view(
            [
                "OpenAI: gpt-5.1", "Google Gemini", "Grok", "Moonshot AI Kimi",
                "Z.ai GLM", "Meta Muse",
            ]
        )
        self.assertEqual(view[0]["provider"], "OpenAI")
        self.assertEqual(view[0]["model"], "GPT-5.1")
        self.assertEqual(icon_file(view[0]["icon"]), "chatgpt.png")
        self.assertRegex(view[0]["icon"], r"^/static/icons/chat_icons/chatgpt\.png\?v=[0-9a-f]{12}$")
        # Eintrag ohne Modellname behält Provider-Label, kein Icon-Verlust:
        self.assertEqual(view[1]["provider"], "Gemini")
        self.assertEqual(view[1]["model"], "")
        self.assertEqual(icon_file(view[1]["icon"]), "gemini-icon.png")
        self.assertEqual(icon_file(view[3]["icon"]), "kimi.svg")
        self.assertEqual(icon_file(view[4]["icon"]), "zai.svg")
        self.assertEqual(icon_file(view[5]["icon"]), "meta.svg")
        self.assertEqual(view[5]["provider"], "Meta")
        # Unbekanntes Label bleibt erhalten, aber ohne Icon:
        unknown = snapshots.consulted_models_view(["FooAI: x"])
        self.assertEqual(unknown[0]["provider"], "")
        self.assertEqual(unknown[0]["icon"], "")

    def test_consensus_model_view_resolves_provider_and_pro(self):
        pro = snapshots.consensus_model_view("Anthropic-Pro")
        self.assertEqual(pro["provider"], "Anthropic")
        self.assertTrue(pro["pro"])
        self.assertEqual(icon_file(pro["icon"]), "claude.png")
        self.assertTrue(pro["model"])  # konkretes Modell aufgelöst
        direct = snapshots.consensus_model_view(snapshots.cfg.GEMINI_38_FLASH_MODEL)
        self.assertEqual(direct["provider"], "Gemini")
        self.assertFalse(direct["pro"])
        kimi = snapshots.consensus_model_view("Kimi-Pro")
        glm = snapshots.consensus_model_view("GLM")
        self.assertEqual(kimi["provider"], "Kimi")
        self.assertEqual(icon_file(kimi["icon"]), "kimi.svg")
        self.assertTrue(kimi["model"])
        self.assertEqual(glm["provider"], "GLM")
        self.assertEqual(icon_file(glm["icon"]), "zai.svg")
        self.assertTrue(glm["model"])
        muse = snapshots.consensus_model_view("Meta-Pro")
        self.assertEqual(muse["provider"], "Meta")
        self.assertEqual(icon_file(muse["icon"]), "meta.svg")
        self.assertEqual(muse["model"], "Muse Spark 1.3")
        self.assertTrue(muse["pro"])
        self.assertIsNone(snapshots.consensus_model_view(""))


class PendingResultTests(unittest.TestCase):
    def test_requires_uid_question_and_consensus(self):
        self.assertIsNone(snapshots.build_pending_result(None, "q", "c", None, "", {}, [], None, "m"))
        self.assertIsNone(snapshots.build_pending_result("u", "", "c", None, "", {}, [], None, "m"))
        self.assertIsNone(snapshots.build_pending_result("u", "q", "  ", None, "", {}, [], None, "m"))

    def test_account_deletion_tombstone_fences_pending_result_write(self):
        db = FakeDb()
        db.stores["account_deletion_jobs"]["owner"] = {"status": "pending"}
        payload = snapshots.build_pending_result(
            "owner", "Question", "Consensus", None, "", {}, ["OpenAI"], None, "OpenAI"
        )

        with self.assertRaises(snapshots.persistence_guard.AccountDeletionInProgress):
            snapshots.save_pending_result(payload, db=db)

        self.assertFalse(db.stores[snapshots.PENDING_COLLECTION])

    def test_caps_applied(self):
        payload = snapshots.build_pending_result(
            "u", "q" * 5000, "c" * (snapshots.MAX_CONSENSUS_CHARS + 50),
            None, "d" * (snapshots.MAX_DIFFERENCES_TEXT_CHARS + 50),
            {}, ["OpenAI"], None, "Anthropic",
        )
        self.assertEqual(len(payload["question"]), snapshots.MAX_QUESTION_CHARS)
        self.assertLessEqual(len(payload["consensus_md"]), snapshots.MAX_CONSENSUS_CHARS + 20)
        self.assertTrue(payload["consensus_md"].endswith("*[truncated]*"))
        self.assertEqual(len(payload["differences_text"]), snapshots.MAX_DIFFERENCES_TEXT_CHARS)
        self.assertEqual(payload["owner_uid"], "u")
        self.assertTrue(payload["answered_at"])

    def test_index_eligible(self):
        sources = [{"url": "https://a"}, {"url": "https://b"}]
        models = ["A", "B", "C"]
        good_question = "Wie funktioniert Photosynthese?"
        self.assertTrue(snapshots.compute_index_eligible(good_question, "x" * 600, sources, models))
        self.assertFalse(snapshots.compute_index_eligible(good_question, "x" * 100, sources, models))
        self.assertFalse(snapshots.compute_index_eligible(good_question, "x" * 600, sources[:1], models))
        self.assertFalse(snapshots.compute_index_eligible(good_question, "x" * 600, sources, models[:2]))
        self.assertFalse(snapshots.compute_index_eligible("kurz", "x" * 600, sources, models))

    def test_index_eligible_uses_limits_config(self):
        sources = [{"url": "https://a"}, {"url": "https://b"}]
        models = ["A", "B", "C"]
        good_question = "Wie funktioniert Photosynthese?"
        original = cfg.get_limits_config()
        try:
            cfg.apply_limits({**original, "share_min_consensus_chars": 50})
            self.assertTrue(snapshots.compute_index_eligible(good_question, "x" * 100, sources, models))
            cfg.apply_limits({**original, "share_min_sources": 5})
            self.assertFalse(snapshots.compute_index_eligible(good_question, "x" * 600, sources, models))
        finally:
            cfg.apply_limits(original)


class PublicPayloadTests(unittest.TestCase):
    def test_whitelist_excludes_internal_fields(self):
        data = make_pending()
        data.update({
            "owner_uid": "secret-uid",
            "reports_count": 3,
            "indexed": True,
            "index_eligible": True,
            "question_hash": "h",
            "source_result_id": "r",
            "status": "active",
            "slug": "slug",
            "created_at": datetime(2026, 6, 11, tzinfo=timezone.utc),
        })
        payload = snapshots.public_share_payload(data)
        for forbidden in ("owner_uid", "reports_count", "indexed", "index_eligible",
                          "question_hash", "source_result_id", "status", "expires_at"):
            self.assertNotIn(forbidden, payload)
        self.assertEqual(payload["question"], data["question"])
        self.assertEqual(payload["created_at"], "2026-06-11T00:00:00+00:00")

    def test_citation_contains_canonical_url(self):
        payload = snapshots.public_share_payload(make_pending())
        citation = snapshots.build_citation(payload, "https://www.consens.io/s/slug-abc")
        self.assertIn("consens.io. (2026-06-11).", citation)
        self.assertIn('Consensus answer to "Wie funktioniert Photosynthese in Pflanzen?".', citation)
        self.assertIn("Models consulted: OpenAI: gpt-test, Google Gemini.", citation)
        self.assertIn("Consensus model: Anthropic.", citation)
        self.assertIn("Sources: https://www.consens.io/s/slug-abc#shareSources", citation)
        self.assertIn("Retrieved from https://www.consens.io/s/slug-abc", citation)

    def test_citation_empty_without_models(self):
        payload = snapshots.public_share_payload(make_pending(included_models=[]))
        self.assertEqual(snapshots.build_citation(payload, "https://x"), "")


class PublicMarkdownTests(unittest.TestCase):
    SOURCES = [{"id": "S1", "url": "https://example.org/a"}, {"id": "S2", "url": "https://example.org/b"}]

    def test_script_and_raw_html_neutralized(self):
        html = render_public_markdown("Hallo <script>alert(1)</script> <img src=x onerror=alert(1)>")
        # Rohes HTML aus LLM-Antworten wird zu Text escaped, nie zu Markup.
        self.assertNotIn("<script", html)
        self.assertNotIn("<img", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertIn("&lt;img", html)

    def test_javascript_links_stripped(self):
        html = render_public_markdown("[klick mich](javascript:alert(1))")
        self.assertNotIn('href="javascript', html)
        self.assertNotIn("href='javascript", html)

    def test_http_links_get_rel(self):
        html = render_public_markdown("[ok](https://example.org)")
        self.assertIn('href="https://example.org"', html)
        self.assertIn("nofollow", html)

    def test_source_tags_become_anchor_links(self):
        html = render_public_markdown("Fakt eins. [S1] Fakt zwei. [S1, S2]", self.SOURCES)
        self.assertIn('href="#src-1"', html)
        self.assertIn('href="#src-2"', html)
        # Public references use numbers; source names remain in the bibliography.
        self.assertIn(">[1]<", html)
        self.assertNotIn("[S1]", html)

    def test_sentence_end_source_tags_follow_punctuation(self):
        html = render_public_markdown(
            'Fakt eins [S1]. Frage [S2]? "Zitat [S1]."',
            self.SOURCES,
        )
        self.assertIn('Fakt eins.<a href="#src-1"', html)
        self.assertIn('Frage?<a href="#src-2"', html)
        self.assertIn('"Zitat."<a href="#src-1"', html)

    def test_source_tags_without_url_fall_back_to_id(self):
        html = render_public_markdown("Fakt. [S1]", [{"id": "S1", "url": ""}])
        self.assertIn('href="#src-1"', html)
        self.assertIn(">[1]<", html)

    def test_unknown_source_tags_untouched(self):
        html = render_public_markdown("Fakt. [S9]", self.SOURCES)
        self.assertNotIn('href="#src-9"', html)
        self.assertIn("[S9]", html)

    def test_source_tags_in_code_untouched(self):
        html = render_public_markdown("```\nx = arr[1]\n```", self.SOURCES)
        self.assertNotIn("#src-1", html)

    def test_tables_render(self):
        html = render_public_markdown("| a | b |\n| --- | --- |\n| 1 | 2 |")
        self.assertIn("<table>", html)

    def test_latex_delimiters_survive_markdown_for_katex(self):
        html = render_public_markdown(
            r"\[ \det(DF)\equiv -2 \] and \(F:\mathbb C^3\to\mathbb C^3\)"
        )
        self.assertIn(r"\[ \det(DF)\equiv -2 \]", html)
        self.assertIn(r"\(F:\mathbb C^3\to\mathbb C^3\)", html)

    def test_latex_delimiters_in_code_stay_literal(self):
        html = render_public_markdown(r"`\[ literal \]`")
        self.assertIn(r"<code>\[ literal \]</code>", html)
        self.assertNotIn(r"<code>\\[ literal \\]</code>", html)

    def test_multiline_equations_do_not_become_markdown_headings(self):
        for left, right in [(r"\[", r"\]"), ("$$", "$$"),
                            (r"\begin{align}", r"\end{align}")]:
            with self.subTest(delimiter=left):
                formula = (
                    left + "\n" + r"\boxed{x_{1,2}" + "\n=\n"
                    + r"1-\frac p2 \pm \frac{i}{2}\sqrt{u+12+\frac{16}{p}}}"
                    + "\n" + right
                )
                html = render_public_markdown("## Ergebnis\n\n" + formula + "\n\nWeiter **im Text**.")
                self.assertIn(formula, html)
                self.assertNotIn("<h1>", html)
                self.assertEqual(html.count("<h2>"), 1)
                self.assertIn("<strong>im Text</strong>", html)

    def test_formula_markup_and_tex_escapes_survive_public_markdown(self):
        formula = "\\[\nx_1+x_2\n- y\n= 17{,}5\\%\n\\]"
        html = render_public_markdown(formula)
        self.assertIn(formula, html)
        self.assertNotIn("<li>", html)
        self.assertNotIn("<em>", html)

    def test_plaintext_strips_and_clips(self):
        text = markdown_to_plaintext("# Titel\n\nEin **fetter** Satz.", limit=15)
        self.assertNotIn("<", text)
        self.assertNotIn("#", text)
        self.assertLessEqual(len(text), 15)

    def test_plaintext_strips_source_tags(self):
        text = markdown_to_plaintext("Fakt eins. [S1] Fakt zwei. [S1, S2]")
        self.assertNotIn("[S1]", text)
        self.assertNotIn("[S1, S2]", text)


    def test_grounding_redirects_show_the_site_they_point_at(self):
        # Geminis Grounding-Links tragen alle denselben Google-Host; die echte
        # Domain steht im Titel. Ohne Aufloesung heisst die halbe Quellenliste
        # "vertexaisearch.cloud.google.com".
        redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc123"
        self.assertEqual(source_host(redirect, "belarc.com"), "belarc.com")
        self.assertEqual(source_site_name(redirect, "belarc.com"), "belarc")
        # Ein Titel, der keine nackte Domain ist, darf nichts vortaeuschen.
        self.assertEqual(
            source_host(redirect, "Prompt Caching in the API"),
            "vertexaisearch.cloud.google.com",
        )
        # Direkte Quellen bleiben unveraendert.
        self.assertEqual(source_host("https://www.anthropic.com/pricing", "Pricing"), "anthropic.com")


class ShareFlowTests(unittest.TestCase):
    def setUp(self):
        self.db = FakeDb()
        self.uid = "user-1"

    def _store_pending(self, result_id=None, **overrides):
        result_id = result_id or snapshots.generate_share_id()
        self.db.stores[snapshots.PENDING_COLLECTION][result_id] = make_pending(self.uid, **overrides)
        return result_id

    def test_a_new_share_gets_its_redirects_resolved_in_the_background(self):
        result_id = self._store_pending()
        with patch.object(snapshots, "schedule_share_cleanup") as schedule:
            created = snapshots.create_share_from_pending(self.uid, result_id, db=self.db, consume_quota=lambda: True)
            again = snapshots.create_share_from_pending(self.uid, result_id, db=self.db, consume_quota=lambda: True)
        # Once, for the share actually created; sharing again returns the same page.
        schedule.assert_called_once_with(created["share_id"])
        self.assertFalse(again["created"])

    def test_unknown_result_id_raises_not_found(self):
        with self.assertRaises(ShareError) as ctx:
            snapshots.create_share_from_pending(self.uid, snapshots.generate_share_id(),
                                                db=self.db, consume_quota=lambda: True)
        self.assertEqual(ctx.exception.code, "not_found")

    def test_invalid_result_id_raises_not_found(self):
        with self.assertRaises(ShareError) as ctx:
            snapshots.create_share_from_pending(self.uid, "../../etc/passwd",
                                                db=self.db, consume_quota=lambda: True)
        self.assertEqual(ctx.exception.code, "not_found")

    def test_foreign_result_raises_forbidden(self):
        result_id = self._store_pending()
        with self.assertRaises(ShareError) as ctx:
            snapshots.create_share_from_pending("other-user", result_id,
                                                db=self.db, consume_quota=lambda: True)
        self.assertEqual(ctx.exception.code, "forbidden")

    def test_expired_result_is_deleted_and_not_found(self):
        result_id = self._store_pending(
            expires_at=datetime.now(timezone.utc) - timedelta(hours=1))
        with self.assertRaises(ShareError) as ctx:
            snapshots.create_share_from_pending(self.uid, result_id,
                                                db=self.db, consume_quota=lambda: True)
        self.assertEqual(ctx.exception.code, "not_found")
        self.assertNotIn(result_id, self.db.stores[snapshots.PENDING_COLLECTION])

    def test_quota_exceeded(self):
        result_id = self._store_pending()
        with self.assertRaises(ShareError) as ctx:
            snapshots.create_share_from_pending(self.uid, result_id,
                                                db=self.db, consume_quota=lambda: False)
        self.assertEqual(ctx.exception.code, "quota_exceeded")

    def test_create_share_snapshot(self):
        result_id = self._store_pending()
        result = snapshots.create_share_from_pending(self.uid, result_id,
                                                     db=self.db, consume_quota=lambda: True)
        self.assertTrue(result["created"])
        share = self.db.stores[snapshots.SHARES_COLLECTION][result["share_id"]]
        self.assertEqual(share["status"], "active")
        self.assertEqual(share["owner_uid"], self.uid)
        self.assertEqual(share["slug"], result["slug"])
        self.assertFalse(share["indexed"])
        self.assertEqual(share["reports_count"], 0)
        self.assertIn("question_hash", share)
        # Backlink für Idempotenz
        pending = self.db.stores[snapshots.PENDING_COLLECTION][result_id]
        self.assertEqual(pending["share_id"], result["share_id"])

    def test_account_deletion_tombstone_fences_share_publication(self):
        result_id = self._store_pending()
        self.db.stores["account_deletion_jobs"][self.uid] = {"status": "pending"}

        with self.assertRaises(
            snapshots.persistence_guard.AccountDeletionInProgress
        ):
            snapshots.create_share_from_pending(
                self.uid,
                result_id,
                db=self.db,
                consume_quota=lambda: True,
            )

        self.assertFalse(self.db.stores[snapshots.SHARES_COLLECTION])

    def test_create_share_is_idempotent(self):
        result_id = self._store_pending()
        quota_calls = []

        def quota():
            quota_calls.append(1)
            return True

        first = snapshots.create_share_from_pending(self.uid, result_id, db=self.db, consume_quota=quota)
        second = snapshots.create_share_from_pending(self.uid, result_id, db=self.db, consume_quota=quota)
        self.assertEqual(first["share_id"], second["share_id"])
        self.assertFalse(second["created"])
        self.assertEqual(len(quota_calls), 1)

    def test_a_blocked_page_is_not_replaced_by_another_one(self):
        result_id = self._store_pending()

        def share(**options):
            return snapshots.create_share_from_pending(
                self.uid, result_id, db=self.db, consume_quota=lambda: True, **options)

        first = share()["share_id"]
        snapshots.moderate_share(first, action="block", db=self.db)
        for visibility in ("public", "private"):
            with self.assertRaises(snapshots.ShareError) as caught:
                share(visibility=visibility)
            self.assertEqual(caught.exception.code, "share_not_active")
        self.assertEqual(list(self.db.stores[snapshots.SHARES_COLLECTION]), [first])

        snapshots.moderate_share(first, action="unblock", db=self.db)
        self.assertEqual(share()["share_id"], first)

    def test_publication_failure_cannot_leave_share_without_backlink(self):
        result_id = self._store_pending()
        self.db.fail_transaction_after_staged_writes = 2

        with self.assertRaisesRegex(RuntimeError, "injected transaction failure"):
            snapshots.create_share_from_pending(
                self.uid,
                result_id,
                db=self.db,
                consume_quota=lambda: True,
            )

        pending = self.db.stores[snapshots.PENDING_COLLECTION][result_id]
        self.assertNotIn("share_id", pending)
        self.assertNotIn("public_share_id", pending)
        self.assertEqual(self.db.stores[snapshots.SHARES_COLLECTION], {})

    def test_private_and_public_snapshots_are_distinct_and_idempotent(self):
        result_id = self._store_pending()
        quota_calls = []

        def quota():
            quota_calls.append(1)
            return True

        private = snapshots.create_share_from_pending(
            self.uid, result_id, db=self.db, consume_quota=quota, visibility="private"
        )
        private_again = snapshots.create_share_from_pending(
            self.uid, result_id, db=self.db, consume_quota=quota, visibility="private"
        )
        public = snapshots.create_share_from_pending(
            self.uid, result_id, db=self.db, consume_quota=quota, visibility="public"
        )
        self.assertEqual(private["share_id"], private_again["share_id"])
        self.assertNotEqual(private["share_id"], public["share_id"])
        self.assertEqual(len(quota_calls), 2)
        self.assertEqual(
            self.db.stores[snapshots.SHARES_COLLECTION][private["share_id"]]["visibility"],
            "private",
        )

    def test_pending_result_reuse_requires_owner_and_unexpired_ttl(self):
        db = FakeDb()
        result_id = "P" * 16
        db.stores["pending_results"][result_id] = make_pending(uid="owner")
        self.assertTrue(snapshots.pending_result_is_available("owner", result_id, db=db))
        self.assertFalse(snapshots.pending_result_is_available("other", result_id, db=db))
        db.stores["pending_results"][result_id]["expires_at"] = (
            datetime.now(timezone.utc) - timedelta(seconds=1)
        )
        self.assertFalse(snapshots.pending_result_is_available("owner", result_id, db=db))

    def test_pending_result_provenance_fails_closed_without_aware_expiry(self):
        for expires_at in (None, datetime.now() + timedelta(hours=1)):
            db = FakeDb()
            result_id = "N" * 16
            pending = make_pending(uid="owner")
            if expires_at is None:
                pending.pop("expires_at", None)
            else:
                pending["expires_at"] = expires_at
            db.stores["pending_results"][result_id] = pending

            self.assertFalse(
                snapshots.pending_result_is_available("owner", result_id, db=db)
            )
            with self.assertRaises(ShareError) as rejected:
                snapshots.create_share_from_pending("owner", result_id, db=db)
            self.assertEqual(rejected.exception.code, "not_found")

    def test_private_share_cannot_be_reported(self):
        result_id = self._store_pending()
        created = snapshots.create_share_from_pending(
            self.uid, result_id, db=self.db, consume_quota=lambda: True,
            visibility="private",
        )
        with self.assertRaises(ShareError):
            snapshots.report_share(created["share_id"], "spam", db=self.db)

    def test_revoke_by_owner(self):
        result_id = self._store_pending()
        created = snapshots.create_share_from_pending(self.uid, result_id,
                                                      db=self.db, consume_quota=lambda: True)
        snapshots.revoke_share(created["share_id"], self.uid, db=self.db)
        share = self.db.stores[snapshots.SHARES_COLLECTION][created["share_id"]]
        self.assertEqual(share["status"], "revoked")

    def test_revoke_foreign_share_forbidden_unless_admin(self):
        result_id = self._store_pending()
        created = snapshots.create_share_from_pending(self.uid, result_id,
                                                      db=self.db, consume_quota=lambda: True)
        with self.assertRaises(ShareError) as ctx:
            snapshots.revoke_share(created["share_id"], "other-user", db=self.db)
        self.assertEqual(ctx.exception.code, "forbidden")
        snapshots.revoke_share(created["share_id"], "other-user", is_admin=True, db=self.db)
        self.assertEqual(self.db.stores[snapshots.SHARES_COLLECTION][created["share_id"]]["status"], "revoked")

    def test_revoke_is_fenced_during_account_deletion(self):
        result_id = self._store_pending()
        created = snapshots.create_share_from_pending(self.uid, result_id,
                                                      db=self.db, consume_quota=lambda: True)
        self.db.stores["account_deletion_jobs"][self.uid] = {"status": "pending"}

        with self.assertRaises(snapshots.persistence_guard.AccountDeletionInProgress):
            snapshots.revoke_share(created["share_id"], self.uid, db=self.db)

        self.assertEqual(
            self.db.stores[snapshots.SHARES_COLLECTION][created["share_id"]]["status"],
            "active",
        )

    def test_report_share_increments_and_aggregates(self):
        result_id = self._store_pending()
        created = snapshots.create_share_from_pending(self.uid, result_id,
                                                      db=self.db, consume_quota=lambda: True)
        count = snapshots.report_share(created["share_id"], "spam", db=self.db)
        self.assertEqual(count, 1)
        count = snapshots.report_share(created["share_id"], "kein-gueltiger-grund", db=self.db)
        self.assertEqual(count, 2)
        share = self.db.stores[snapshots.SHARES_COLLECTION][created["share_id"]]
        self.assertEqual(share["reports_count"], 2)
        self.assertEqual(share["report_reasons"], {"spam": 1, "other": 1})

    def test_report_share_rejects_inactive_or_unknown(self):
        with self.assertRaises(ShareError):
            snapshots.report_share(snapshots.generate_share_id(), "spam", db=self.db)
        result_id = self._store_pending()
        created = snapshots.create_share_from_pending(self.uid, result_id,
                                                      db=self.db, consume_quota=lambda: True)
        snapshots.revoke_share(created["share_id"], self.uid, db=self.db)
        with self.assertRaises(ShareError):
            snapshots.report_share(created["share_id"], "spam", db=self.db)

    def test_report_fields_stay_out_of_public_payload(self):
        payload = snapshots.public_share_payload({
            "question": "q", "report_reasons": {"spam": 1}, "last_reported_at": "x",
        })
        self.assertNotIn("report_reasons", payload)
        self.assertNotIn("last_reported_at", payload)

    def test_list_shares_for_owner_is_whitelisted(self):
        result_id = self._store_pending()
        created = snapshots.create_share_from_pending(self.uid, result_id,
                                                      db=self.db, consume_quota=lambda: True)
        other_id = snapshots.generate_share_id()
        self.db.stores[snapshots.SHARES_COLLECTION][other_id] = {"owner_uid": "someone-else", "question": "x"}

        shares = snapshots.list_shares_for_owner(self.uid, db=self.db)
        self.assertEqual(len(shares), 1)
        self.assertEqual(shares[0]["share_id"], created["share_id"])
        self.assertEqual(set(shares[0].keys()), {
            "share_id", "path", "question", "status", "visibility", "created_at",
            "indexed", "index_requested", "index_eligible",
        })


class ModerationAndCleanupTests(unittest.TestCase):
    def setUp(self):
        self.db = FakeDb()
        self.uid = "user-1"
        snapshots.invalidate_share_cache()

    def _make_share(self, **overrides):
        share_id = snapshots.generate_share_id()
        doc = make_pending(self.uid)
        doc.update({
            "status": "active", "slug": "test-slug", "indexed": False,
            "index_eligible": True, "reports_count": 0,
            "question_hash": snapshots.question_hash(doc["question"]),
            "created_at": datetime(2026, 6, 1, tzinfo=timezone.utc),
        })
        doc.update(overrides)
        self.db.stores[snapshots.SHARES_COLLECTION][share_id] = doc
        return share_id

    def _share(self, share_id):
        return self.db.stores[snapshots.SHARES_COLLECTION][share_id]

    def test_block_sets_status_and_clears_indexed(self):
        share_id = self._make_share(indexed=True, needs_review=True)
        result = snapshots.moderate_share(share_id, action="block", db=self.db)
        stored = self._share(share_id)
        self.assertEqual(stored["status"], "blocked")
        self.assertFalse(stored["indexed"])
        self.assertFalse(stored["needs_review"])
        self.assertEqual(result["status"], "blocked")

    def test_unblock_requires_blocked_status(self):
        share_id = self._make_share(status="blocked")
        snapshots.moderate_share(share_id, action="unblock", db=self.db)
        self.assertEqual(self._share(share_id)["status"], "active")
        with self.assertRaises(ShareError):
            snapshots.moderate_share(share_id, action="unblock", db=self.db)

    def test_indexed_only_for_active_shares(self):
        share_id = self._make_share()
        snapshots.moderate_share(share_id, indexed=True, db=self.db)
        self.assertTrue(self._share(share_id)["indexed"])
        snapshots.moderate_share(share_id, indexed=False, db=self.db)
        self.assertFalse(self._share(share_id)["indexed"])

        blocked_id = self._make_share(status="blocked")
        with self.assertRaises(ShareError):
            snapshots.moderate_share(blocked_id, indexed=True, db=self.db)
        # De-Indexieren bleibt auch für nicht-aktive erlaubt
        snapshots.moderate_share(blocked_id, indexed=False, db=self.db)

    def test_moderation_is_fenced_during_account_deletion(self):
        share_id = self._make_share()
        self.db.stores["account_deletion_jobs"][self.uid] = {"status": "pending"}

        with self.assertRaises(snapshots.persistence_guard.AccountDeletionInProgress):
            snapshots.moderate_share(share_id, indexed=True, db=self.db)

        self.assertFalse(self._share(share_id)["indexed"])

    def test_moderate_validates_input(self):
        share_id = self._make_share()
        with self.assertRaises(ShareError):
            snapshots.moderate_share(share_id, action="purge", db=self.db)
        with self.assertRaises(ShareError):
            snapshots.moderate_share(share_id, db=self.db)
        with self.assertRaises(ShareError):
            snapshots.moderate_share(snapshots.generate_share_id(), action="block", db=self.db)

    def test_revoke_cannot_be_blocked(self):
        share_id = self._make_share(status="revoked")
        with self.assertRaises(ShareError):
            snapshots.moderate_share(share_id, action="block", db=self.db)

    def test_admin_hard_delete_removes_share_watch_and_followers(self):
        share_id = self._make_share(indexed=True)
        self.db.stores["watches"]["watch-1"] = {
            "share_id": share_id,
            "owner_uid": self.uid,
        }
        self.db.stores["watch_followers"]["follower-1"] = {
            "share_id": share_id,
            "email": "reader@example.test",
        }

        result = snapshots.hard_delete_share(share_id, db=self.db)

        self.assertNotIn(share_id, self.db.stores[snapshots.SHARES_COLLECTION])
        self.assertNotIn("watch-1", self.db.stores["watches"])
        self.assertNotIn("follower-1", self.db.stores["watch_followers"])
        self.assertEqual(result["watches_deleted"], 1)
        self.assertEqual(result["followers_deleted"], 1)

    def test_admin_hard_delete_rejects_missing_share(self):
        with self.assertRaisesRegex(ShareError, "not found"):
            snapshots.hard_delete_share(snapshots.generate_share_id(), db=self.db)

    def test_repeated_anonymous_reports_flag_review_but_never_deindex(self):
        """One visitor repeating the same report must not deindex a page (R19)."""
        share_id = self._make_share(indexed=True)
        for _ in range(snapshots.REPORT_REVIEW_THRESHOLD * 4):
            snapshots.report_share(share_id, "spam", db=self.db)
        stored = self._share(share_id)
        self.assertEqual(stored["reports_count"], snapshots.REPORT_REVIEW_THRESHOLD * 4)
        self.assertEqual(stored["report_reasons"], {"spam": snapshots.REPORT_REVIEW_THRESHOLD * 4})
        self.assertTrue(stored["indexed"])
        self.assertTrue(stored["needs_review"])
        self.assertIn(share_id, [
            item["share_id"] for item in snapshots.list_shares_for_admin(db=self.db, only_reported=True)
        ])

        # The reports stay actionable: a moderator can still take it out.
        snapshots.moderate_share(share_id, indexed=False, db=self.db)
        stored = self._share(share_id)
        self.assertFalse(stored["indexed"])
        self.assertFalse(stored["needs_review"])

    def test_reports_below_threshold_keep_indexed(self):
        share_id = self._make_share(indexed=True)
        snapshots.report_share(share_id, "spam", db=self.db)
        stored = self._share(share_id)
        self.assertTrue(stored["indexed"])
        self.assertNotIn("needs_review", stored)

    def test_admin_list_prioritizes_review_and_reports(self):
        plain = self._make_share()
        reported = self._make_share(reports_count=2)
        urgent = self._make_share(reports_count=7, needs_review=True)

        shares = snapshots.list_shares_for_admin(db=self.db)
        self.assertEqual([s["share_id"] for s in shares], [urgent, reported, plain])

        reported_only = snapshots.list_shares_for_admin(db=self.db, only_reported=True)
        self.assertEqual([s["share_id"] for s in reported_only], [urgent, reported])
        # Moderationsfelder vorhanden, Snapshot-Inhalte nicht
        self.assertNotIn("consensus_md", reported_only[0])
        self.assertEqual(reported_only[0]["reports_count"], 7)

    def test_reported_share_beyond_the_first_window_is_found_by_paging(self):
        """R24: filtering happens before the limit, and paging never skips or
        repeats an id across page boundaries."""
        base = datetime(2026, 9, 1, tzinfo=timezone.utc)
        plain_ids = [
            self._make_share(created_at=base + timedelta(minutes=index))
            for index in range(30)
        ]
        late_reported = self._make_share(
            reports_count=1, created_at=base + timedelta(days=5),
        )
        first = snapshots.list_shares_for_admin_page(
            db=self.db, only_reported=True, max_items=5,
        )
        self.assertEqual([row["share_id"] for row in first["items"]], [late_reported])
        self.assertFalse(first["has_more"])

        seen = []
        cursor = ""
        while True:
            page = snapshots.list_shares_for_admin_page(
                db=self.db, only_reported=False, max_items=7, cursor=cursor,
            )
            seen.extend(row["share_id"] for row in page["items"])
            if not page["has_more"]:
                break
            cursor = page["next_cursor"]
        self.assertEqual(sorted(seen), sorted(plain_ids + [late_reported]))
        self.assertEqual(len(seen), len(set(seen)))
        # Newest first overall.
        self.assertEqual(seen[0], late_reported)

    def test_bounded_share_lists_make_truncation_visible_in_the_ui(self):
        from pathlib import Path

        root = Path(__file__).resolve().parents[1]
        admin_js = (root / "static" / "js" / "admin.js").read_text(encoding="utf-8")
        dialog_js = (root / "static" / "js" / "share-dialog.js").read_text(encoding="utf-8")
        self.assertIn("sharesNextCursor = data.has_more ? data.next_cursor : null", admin_js)
        self.assertIn("'Show more'", admin_js)
        self.assertIn("&cursor=${encodeURIComponent(sharesNextCursor)}", admin_js)
        self.assertIn("data.has_more ? data.next_cursor", dialog_js)
        self.assertIn("encodeURIComponent(cursor)", dialog_js)
        self.assertIn('"Load more"', dialog_js)

    def test_owner_list_falls_back_to_in_memory_order_while_the_index_builds(self):
        from google.api_core.exceptions import FailedPrecondition

        base = datetime(2026, 9, 1, tzinfo=timezone.utc)
        ids = [
            self._make_share(created_at=base + timedelta(minutes=index))
            for index in range(3)
        ]

        class Ordered:
            def limit(self, _n):
                return self

            def stream(self):
                raise FailedPrecondition("index missing")

        with patch.object(
            FakeQuery, "order_by", create=True,
            new=lambda self, *a, **k: Ordered(),
        ):
            page = snapshots.list_shares_for_owner_page(self.uid, db=self.db, max_items=2)
        self.assertEqual([row["share_id"] for row in page["items"]], ids[::-1][:2])
        self.assertTrue(page["has_more"])

    def test_owner_list_is_newest_first_with_a_continuation_contract(self):
        base = datetime(2026, 9, 1, tzinfo=timezone.utc)
        ids = [
            self._make_share(created_at=base + timedelta(minutes=index))
            for index in range(5)
        ]
        first = snapshots.list_shares_for_owner_page(self.uid, db=self.db, max_items=2)
        self.assertEqual([row["share_id"] for row in first["items"]], ids[::-1][:2])
        self.assertTrue(first["has_more"])
        second = snapshots.list_shares_for_owner_page(
            self.uid, db=self.db, max_items=10, cursor=first["next_cursor"],
        )
        self.assertEqual([row["share_id"] for row in second["items"]], ids[::-1][2:])
        self.assertFalse(second["has_more"])
        self.assertIsNone(second["next_cursor"])

    def test_repeated_revoke_finishes_cleanup_without_restarting_retention(self):
        first = datetime.now(timezone.utc) - timedelta(days=31)
        share_id = self._make_share(status="revoked", revoked_at=first)
        self.db.stores["watch_followers"]["reader"] = {"share_id": share_id}

        snapshots.revoke_share(share_id, self.uid, db=self.db)

        self.assertNotIn("reader", self.db.stores["watch_followers"])
        self.assertEqual(self._share(share_id)["revoked_at"], first)
        self.assertEqual(snapshots.cleanup_revoked_shares(db=self.db), 1)

    def test_revoke_removes_followers_even_if_watch_cleanup_fails(self):
        share_id = self._make_share()
        self.db.stores["watch_followers"]["reader"] = {"share_id": share_id}
        with patch("app.services.watch_service.delete_watches_for_share", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                snapshots.revoke_share(share_id, self.uid, db=self.db)

        self.assertEqual(self._share(share_id)["status"], "revoked")
        self.assertNotIn("reader", self.db.stores["watch_followers"])

    def test_cleanup_revoked_shares_after_30_days(self):
        old = self._make_share(status="revoked",
                               revoked_at=datetime.now(timezone.utc) - timedelta(days=31))
        recent = self._make_share(status="revoked",
                                  revoked_at=datetime.now(timezone.utc) - timedelta(days=5))
        active = self._make_share()

        deleted = snapshots.cleanup_revoked_shares(db=self.db)
        store = self.db.stores[snapshots.SHARES_COLLECTION]
        self.assertEqual(deleted, 1)
        self.assertNotIn(old, store)
        self.assertIn(recent, store)
        self.assertIn(active, store)

    def test_cleanup_revoked_shares_drains_more_than_one_page(self):
        old_ids = [
            self._make_share(
                status="revoked",
                revoked_at=datetime.now(timezone.utc) - timedelta(days=31 + index),
            )
            for index in range(5)
        ]
        recent = self._make_share(
            status="revoked",
            revoked_at=datetime.now(timezone.utc) - timedelta(days=2),
        )

        deleted = snapshots.cleanup_revoked_shares(db=self.db, max_docs=2)

        store = self.db.stores[snapshots.SHARES_COLLECTION]
        self.assertEqual(deleted, 5)
        self.assertTrue(all(share_id not in store for share_id in old_ids))
        self.assertIn(recent, store)

    def test_find_canonical_share_prefers_oldest_indexed(self):
        qh = snapshots.question_hash("Wie funktioniert Photosynthese in Pflanzen?")
        self._make_share(indexed=False)  # nicht indexiert: kein Canonical-Ziel
        newer = self._make_share(indexed=True,
                                 created_at=datetime(2026, 6, 10, tzinfo=timezone.utc))
        oldest = self._make_share(indexed=True,
                                  created_at=datetime(2026, 6, 2, tzinfo=timezone.utc))
        self._make_share(indexed=True, status="revoked",
                         created_at=datetime(2026, 6, 1, tzinfo=timezone.utc))

        best = snapshots.find_canonical_share(qh, db=self.db)
        self.assertEqual(best["share_id"], oldest)

        other_hash = snapshots.question_hash("ganz andere frage")
        self.assertIsNone(snapshots.find_canonical_share(other_hash, db=self.db))

    def test_list_indexed_share_urls_filters(self):
        indexed = self._make_share(indexed=True)
        self._make_share(indexed=False)
        self._make_share(indexed=True, status="blocked")

        urls = snapshots.list_indexed_share_urls(db=self.db)
        self.assertEqual(len(urls), 1)
        self.assertIn(indexed, urls[0]["path"])
        self.assertEqual(urls[0]["lastmod"], "2026-06-01")

    def test_list_hub_shares_filters_and_enriches(self):
        tracked = self._make_share(
            indexed=True,
            question="Is coffee healthy?",
            differences_data={
                "agreement": {"score": 62},
                "differences": [{"type": "contradiction"}, {"type": "emphasis"}],
                "models_compared": ["a", "b", "c"],
            },
            last_watch_run_at=datetime(2026, 7, 2, tzinfo=timezone.utc),
        )
        plain = self._make_share(indexed=True, question="What is RAM?")
        self._make_share(indexed=False)                      # nicht indexiert
        self._make_share(indexed=True, status="blocked")     # gesperrt
        self._make_share(indexed=True, visibility="private")  # privat

        entries = snapshots.list_hub_shares(db=self.db)
        self.assertEqual(len(entries), 2)
        # Letzter Watch-Run zählt als Aktualisierung -> tracked zuerst.
        first, second = entries
        self.assertIn(tracked, first["path"])
        self.assertEqual(first["score"], 62)
        self.assertEqual(first["contradiction_count"], 1)
        self.assertEqual(first["model_count"], 3)
        self.assertTrue(first["is_watch"])
        self.assertEqual(first["sort_date"], "2026-07-02")
        self.assertIn(plain, second["path"])
        self.assertIsNone(second["score"])
        self.assertFalse(second["is_watch"])
        self.assertEqual(second["sort_date"], "2026-06-01")

    def test_hub_reads_watch_headlines_in_groups_and_skips_private_shares(self):
        stamp = datetime(2026, 9, 1, tzinfo=timezone.utc)
        self._make_share(indexed=True, last_watch_run_at=stamp, visibility="private")
        public = [self._make_share(indexed=True, last_watch_run_at=stamp) for _ in range(61)]
        for share_id in public:
            self.db.stores[snapshots.WATCHES_COLLECTION][share_id] = {
                "share_id": share_id, "status": "active", "created_at": stamp,
                "last_run_at": stamp, "history_points": [],
            }
        self.db.stores[snapshots.WATCHES_COLLECTION]["latest"] = {
            "share_id": public[0], "status": "paused", "created_at": stamp + timedelta(days=1),
            "last_run_at": stamp, "history_points": [],
        }

        rows = snapshots.list_hub_shares(db=self.db)
        self.assertEqual(len(rows), len(public))
        self.assertEqual(rows[0]["watch"]["tone"], "paused")
        self.assertTrue(all(row["watch"]["active"] for row in rows[1:]))
        self.assertEqual(len(self.db.queries), 4)
        self.assertNotIn("consensus_md", self.db.queries[0][3])
        self.assertEqual([len(q[2]) for q in self.db.queries[1:]], [30, 30, 1])
        self.assertCountEqual([key for q in self.db.queries[1:] for key in q[2]], public)

    def test_interrupted_watch_query_keeps_snapshot_rows_without_history_fanout(self):
        stamp = datetime(2026, 9, 1, tzinfo=timezone.utc)
        for _ in range(2):
            key = self._make_share(indexed=True, last_watch_run_at=stamp,
                                   differences_data={"agreement": {"score": 42}})
            self.db.stores[snapshots.WATCHES_COLLECTION][key] = {
                "share_id": key, "status": "active", "created_at": stamp, "history_points": [],
            }
        stream = FakeQuery.stream

        def interrupted(query):
            for doc in stream(query):
                yield doc
                if query._op == "in":
                    raise RuntimeError("interrupted")

        with patch.object(FakeQuery, "stream", interrupted), patch.object(snapshots, "list_watch_history") as history:
            rows = snapshots.list_hub_shares(db=self.db)
        history.assert_not_called()
        self.assertEqual([(row["watch"], row["score"]) for row in rows], [(None, 42), (None, 42)])

    def test_related_and_canonical_queries_never_download_the_answers(self):
        self._make_share(indexed=True, visibility="private")
        share_id = self._make_share(indexed=True)
        self.assertEqual(snapshots.find_canonical_share(self._share(share_id)["question_hash"], db=self.db)["share_id"],
                         share_id)
        self.assertEqual(len(snapshots.list_related_shares("other", "Plants", db=self.db)), 1)
        self.assertEqual(len(self.db.queries), 2)
        for _, _, _, fields in self.db.queries:
            self.assertIn("visibility", fields)
            self.assertNotIn("consensus_md", fields)
            self.assertNotIn("differences_data", fields)

    def test_hub_watch_rows_carry_the_state_their_page_leads_with(self):
        """/questions said "39/100 · 5 models · Tracked" for Watches whose
        pages said "Unchanged since ..." -- and all of them were paused.
        A Watch row carries its page's headline."""
        def point(day, score, run_id, **extra):
            return {"run_id": run_id, "ts": datetime(2026, 9, day, tzinfo=timezone.utc),
                    "agreement_score": score, "changed": False, "severity": "", **extra}

        paused = self._make_share(
            indexed=True, question="Paused watch?",
            differences_data={"agreement": {"score": 39}, "models_compared": ["a"] * 5},
            last_watch_run_at=datetime(2026, 10, 1, tzinfo=timezone.utc),
        )
        active = self._make_share(
            indexed=True, question="Active watch?",
            differences_data={"agreement": {"score": 64}},
            last_watch_run_at=datetime(2026, 10, 15, tzinfo=timezone.utc),
        )
        watches = self.db.stores[snapshots.WATCHES_COLLECTION]
        watches["w-paused"] = {
            "share_id": paused, "status": "paused",
            "created_at": datetime(2026, 9, 1, tzinfo=timezone.utc),
            "last_run_at": datetime(2026, 10, 1, tzinfo=timezone.utc),
            "history_points": [point(1, 70, "r1"), point(8, 71, "r2")],
        }
        watches["w-active"] = {
            "share_id": active, "status": "active",
            "created_at": datetime(2026, 9, 1, tzinfo=timezone.utc),
            "last_run_at": datetime(2026, 10, 15, tzinfo=timezone.utc),
            "history_points": [point(24, 64, "r3"), point(29, 66, "r4")],
        }

        rows = {entry["question"]: entry for entry in snapshots.list_hub_shares(db=self.db)}
        self.assertEqual(rows["Paused watch?"]["watch"],
                         {"tone": "paused", "headline": "Paused · last checked Oct 1", "active": False})
        self.assertEqual(rows["Active watch?"]["watch"],
                         {"tone": "steady", "headline": "Unchanged since Sep 24", "active": True})
        # No score or model count from the first answer next to the state.
        for row in rows.values():
            self.assertIsNone(row["score"])
            self.assertEqual((row["model_count"], row["contradiction_count"]), (0, 0))

    def test_list_related_shares_only_indexed_active_and_excludes_self(self):
        current = self._make_share(indexed=True,
                                   question="Wie funktioniert Photosynthese in Pflanzen?")
        related = self._make_share(indexed=True,
                                   question="Photosynthese und Chlorophyll erklaert",
                                   slug="photo-slug")
        self._make_share(indexed=False, question="Photosynthese fuer Kinder")  # noindex
        self._make_share(indexed=True, status="blocked",
                         question="Photosynthese im Detail")  # gesperrt

        items = snapshots.list_related_shares(current, "Photosynthese", db=self.db)
        paths = [item["path"] for item in items]
        self.assertEqual(len(items), 1)
        self.assertIn(related, paths[0])
        self.assertNotIn(current, paths[0])
        self.assertEqual(set(items[0].keys()), {"path", "question", "models_count"})

    def test_list_related_shares_ranks_by_token_overlap(self):
        current = self._make_share(indexed=True, question="How do solar panels work?")
        relevant = self._make_share(indexed=True,
                                    question="Are solar panels worth the cost?",
                                    slug="solar-slug",
                                    created_at=datetime(2026, 5, 1, tzinfo=timezone.utc))
        unrelated = self._make_share(indexed=True,
                                     question="What is the capital of France?",
                                     slug="france-slug",
                                     created_at=datetime(2026, 6, 30, tzinfo=timezone.utc))

        items = snapshots.list_related_shares(current, "How do solar panels work?",
                                              db=self.db)
        # Themen-Treffer schlaegt den neueren, aber unverwandten Share.
        self.assertIn(relevant, items[0]["path"])
        self.assertEqual(len(items), 2)

    def test_related_candidate_pool_serves_different_pages_and_arguments(self):
        solar = self._make_share(indexed=True, question="Solar panels cost")
        france = self._make_share(indexed=True, question="France capital")
        self._make_share(indexed=True, visibility="private")
        self._make_share(indexed=True, status="blocked")
        with patch.object(snapshots, "db_firestore", self.db), patch.object(
            snapshots, "_load_related_candidates", wraps=snapshots._load_related_candidates
        ) as loader:
            first = snapshots.list_related_shares(solar, "France capital", limit=1)
            self.assertIn(france, first[0]["path"])
            first[0]["question"] = "mutated caller copy"
            second = snapshots.list_related_shares(france, "Solar panels", limit=4)
            self.assertIn(solar, second[0]["path"])
            self.assertEqual(len(second), 1)
            self.assertEqual(snapshots.list_related_shares(solar, "France capital")[0]["question"], "France capital")
            self.assertEqual(loader.call_count, 1)
            snapshots.list_related_shares(solar, "France capital", scan_limit=10)
            self.assertEqual(loader.call_count, 2)
            snapshots.moderate_share(france, action="block", db=self.db)
            self.assertEqual(snapshots.list_related_shares(solar, "France capital"), [])
            self.assertEqual(loader.call_count, 3)

    def test_related_pool_expiry_and_explicit_database_bypass(self):
        timer = [0]
        cache = snapshots.TTLCache(maxsize=8, ttl=900, timer=lambda: timer[0])
        item = self._make_share(indexed=True)
        with patch.object(snapshots, "db_firestore", self.db), patch.object(
            snapshots, "_related_candidates_cache", cache
        ), patch.object(snapshots, "_load_related_candidates", wraps=snapshots._load_related_candidates) as loader:
            self.assertEqual(len(snapshots.list_related_shares("other", "")), 1)
            self._share(item)["visibility"] = "private"
            self.assertEqual(snapshots.list_related_shares("other", "", db=self.db), [])
            timer[0] = 899
            self.assertEqual(len(snapshots.list_related_shares("new-page", "")), 1)
            timer[0] = 901
            self.assertEqual(snapshots.list_related_shares("other", ""), [])
            self.assertEqual(loader.call_count, 3)

    def test_related_pool_coalesces_concurrent_misses(self):
        self._make_share(indexed=True)
        with patch.object(snapshots, "db_firestore", self.db), patch.object(
            snapshots, "_load_related_candidates", wraps=snapshots._load_related_candidates
        ) as loader, ThreadPoolExecutor(max_workers=8) as executor:
            results = list(executor.map(lambda i: snapshots.list_related_shares(str(i), "question"), range(24)))
            self.assertTrue(all(len(result) == 1 for result in results))
            self.assertEqual(loader.call_count, 1)

    def test_related_invalidation_during_fill_cannot_leave_stale_pool(self):
        item = self._make_share(indexed=True)
        entered, release, invalidating = Event(), Event(), Event()
        original = snapshots._load_related_candidates

        def delayed_load(db, scan_limit):
            result = original(db, scan_limit)
            entered.set()
            self.assertTrue(release.wait(5))
            return result

        def invalidate():
            self._share(item)["visibility"] = "private"
            invalidating.set()
            snapshots.invalidate_share_cache(item)

        with patch.object(snapshots, "db_firestore", self.db), patch.object(
            snapshots, "_load_related_candidates", side_effect=delayed_load
        ), ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(snapshots.list_related_shares, "other", "")
            try:
                self.assertTrue(entered.wait(5))
                invalidation = executor.submit(invalidate)
                self.assertTrue(invalidating.wait(5))
            finally:
                release.set()
            first.result(timeout=5)
            invalidation.result(timeout=5)
            self.assertEqual(snapshots.list_related_shares("other", ""), [])

    def test_revocation_reaches_a_second_worker_within_the_promised_delay(self):
        """Two isolated process caches: revoke through one, read through both."""
        from cachetools import TTLCache

        share_id = self._make_share()
        clock = [1000.0]
        worker_a = TTLCache(maxsize=16, ttl=snapshots.SHARE_CACHE_TTL_SECONDS, timer=lambda: clock[0])
        worker_b = TTLCache(maxsize=16, ttl=snapshots.SHARE_CACHE_TTL_SECONDS, timer=lambda: clock[0])

        def read(worker):
            with patch.object(snapshots, "_share_cache", worker):
                return snapshots.get_share_cached(share_id, db=self.db)

        self.assertEqual(read(worker_a)["status"], "active")
        self.assertEqual(read(worker_b)["status"], "active")
        with patch.object(snapshots, "_share_cache", worker_a):
            snapshots.revoke_share(share_id, self.uid, db=self.db)

        self.assertEqual(read(worker_a)["status"], "revoked")
        # Worker B only learns about it from its TTL: that is the bound.
        clock[0] += snapshots.SHARE_CACHE_TTL_SECONDS + 1
        self.assertEqual(read(worker_b)["status"], "revoked")

        header_max_age = int(share_router.SHARE_CACHE_CONTROL.split("s-maxage=")[1].split(",")[0])
        browser_max_age = int(share_router.SHARE_CACHE_CONTROL.split("max-age=")[1].split(",")[0])
        stale = int(share_router.SHARE_CACHE_CONTROL.split("stale-while-revalidate=")[1])
        self.assertNotIn("immutable", share_router.SHARE_CACHE_CONTROL)
        self.assertLessEqual(
            snapshots.SHARE_CACHE_TTL_SECONDS + max(header_max_age, browser_max_age) + stale,
            snapshots.PUBLIC_REVOCATION_MAX_DELAY_SECONDS,
        )

    def test_share_cache_returns_cached_until_invalidated(self):
        share_id = self._make_share()
        first = snapshots.get_share_cached(share_id, db=self.db)
        self.assertEqual(first["status"], "active")

        # Direkte Firestore-Änderung: Cache liefert weiter den alten Stand …
        self._share(share_id)["status"] = "blocked"
        cached = snapshots.get_share_cached(share_id, db=self.db)
        self.assertEqual(cached["status"], "active")

        # … bis invalidiert wird (wie bei revoke/moderate).
        snapshots.invalidate_share_cache(share_id)
        fresh = snapshots.get_share_cached(share_id, db=self.db)
        self.assertEqual(fresh["status"], "blocked")

    def test_revoke_invalidates_cache(self):
        share_id = self._make_share()
        snapshots.get_share_cached(share_id, db=self.db)
        snapshots.revoke_share(share_id, self.uid, db=self.db)
        self.assertEqual(snapshots.get_share_cached(share_id, db=self.db)["status"], "revoked")


class SharePageRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app = FastAPI()
        app.state.limiter = limiter
        app.include_router(share_router.router)
        cls.client = TestClient(app)
        cls.share_id = snapshots.generate_share_id()

    def setUp(self):
        # get_share_cached cached sonst das Dokument des vorherigen Tests
        snapshots.invalidate_share_cache()
        # Die Seite erlaubt 30 Abrufe pro Minute; die Klasse als Ganzes ruft
        # sie oefter ab.
        limiter.reset()
        self.related_shares_patch = patch.object(
            share_router.snapshots, "list_related_shares", return_value=[]
        )
        self.related_shares_patch.start()
        self.addCleanup(self.related_shares_patch.stop)
        self.watch_history_patch = patch.object(
            share_router.snapshots, "list_watch_history", return_value=[]
        )
        self.watch_history_patch.start()
        self.addCleanup(self.watch_history_patch.stop)
        self.watch_meta_patch = patch.object(
            share_router.watch_service, "get_public_watch_meta", return_value=None
        )
        self.watch_meta_patch.start()
        self.addCleanup(self.watch_meta_patch.stop)

    def _share_doc(self, **overrides):
        data = make_pending()
        data.update({"status": "active", "slug": "wie-funktioniert-photosynthese-in-pflanzen"})
        data.update(overrides)
        return data

    def test_invalid_id_renders_404_with_noindex(self):
        response = self.client.get("/s/irgendwas-kurz")
        self.assertEqual(response.status_code, 404)
        self.assertIn("noindex", response.headers.get("X-Robots-Tag", ""))

    def test_unknown_id_renders_404(self):
        with patch.object(share_router.snapshots, "get_share", return_value=None):
            response = self.client.get("/s/slug-%s" % self.share_id)
        self.assertEqual(response.status_code, 404)

    def test_revoked_share_renders_410(self):
        doc = self._share_doc(status="revoked")
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertEqual(response.status_code, 410)
        self.assertIn("noindex", response.headers.get("X-Robots-Tag", ""))

    def test_wrong_slug_redirects_to_canonical(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/falscher-slug-%s" % self.share_id, follow_redirects=False)
        self.assertEqual(response.status_code, 301)
        self.assertEqual(response.headers["location"], "/s/%s-%s" % (doc["slug"], self.share_id))

    def test_active_share_renders_content_with_noindex(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertEqual(response.status_code, 200)
        self.assertIn("noindex", response.headers.get("X-Robots-Tag", ""))
        body = response.text
        self.assertIn("Wie funktioniert Photosynthese in Pflanzen?", body)
        self.assertIn("Photosynthese wandelt Licht in Energie um.", body)
        self.assertIn('content="noindex, follow"', body)
        self.assertIn("Ask your own question", body)
        self.assertNotIn("user-1", body)  # owner_uid darf nie im HTML landen

    def test_question_and_answer_carry_their_language_and_stay_untranslated(self):
        # A German page translates the frame; the English answer keeps its
        # words and says it is English, so a screen reader switches voice
        # Too little text to tell names no language.
        doc = self._share_doc(
            question="Is it safe to take ibuprofen with blood pressure medication?",
            consensus_md="It is usually fine for a few days, but it can raise blood pressure and it"
                         " interacts with some of the drugs that are used for it. Ask a pharmacist. [S1]",
        )
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            body = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id)).text
        self.assertRegex(body, r'<h1 id="shareQuestion" class="share-question[^"]*" data-i18n-skip lang="en">')
        self.assertIn('<div class="share-md" data-i18n-skip lang="en">', body)

        snapshots.invalidate_share_cache()
        short = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=short):
            body = self.client.get("/s/%s-%s" % (short["slug"], self.share_id)).text
        self.assertIn('<div class="share-md" data-i18n-skip>', body)

    def test_report_toggle_says_whether_its_form_is_open(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            body = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id)).text
        self.assertIn('id="shareReportToggle" class="share-report-toggle" aria-expanded="false" aria-controls="shareReportForm"', body)
        self.assertIn('<p id="shareReportDone" role="status" tabindex="-1" hidden>', body)

    def test_active_share_preserves_latex_and_loads_katex_renderer(self):
        doc = self._share_doc(
            consensus_md=r"The map \(F:\mathbb C^3\to\mathbb C^3\) has \(\det(DF)=-2\)."
        )
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))

        body = response.text
        self.assertIn(r"\(F:\mathbb C^3\to\mathbb C^3\)", body)
        self.assertIn(r"\(\det(DF)=-2\)", body)
        self.assertRegex(body, r'<script defer src="/static/vendor/katex/0\.19\.1/dist/katex\.min\.js\?v=[\w.-]+"')
        self.assertRegex(body, r'<link rel="stylesheet" href="/static/vendor/katex/0\.19\.1/dist/katex\.min\.css\?v=')
        self.assertNotIn("cdn.jsdelivr.net", body)
        self.assertRegex(body, r"/static/js/math-render\.js\?v=[\w.-]+")
        self.assertRegex(body, r'class="page-shell[^"]*" data-math-render')

    def test_share_without_math_skips_katex_but_names_its_files(self):
        # Most shares have no formula: no blocking KaTeX stylesheet and no
        # 270 KB script. The meta tag lets math-render.js load it if needed.
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))

        body = response.text
        self.assertNotIn('<script defer src="/static/vendor/katex', body)
        self.assertNotIn('<link rel="stylesheet" href="/static/vendor/katex', body)
        self.assertRegex(body, r'<meta name="katex-assets"\s+data-css="/static/vendor/katex/0\.19\.1/dist/katex\.min\.css\?v=')
        self.assertRegex(body, r"/static/js/math-render\.js\?v=[\w.-]+")

    def test_a_shared_diagram_loads_the_script_that_draws_it(self):
        # Most shares have none and load nothing for it (partials/answer_blocks.html).
        plain = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=plain):
            body = self.client.get("/s/%s-%s" % (plain["slug"], self.share_id)).text
        self.assertNotIn("diagram-render.js", body)
        self.assertNotIn("code-highlight.js", body)

        snapshots.invalidate_share_cache()
        doc = self._share_doc(consensus_md="The flow:\n\n```mermaid\nflowchart LR\n  A[Light] --> B[Sugar]\n```\n\nDone.")
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            body = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id)).text
        self.assertIn('<pre><code class="language-mermaid">flowchart LR\n  A[Light] --&gt; B[Sugar]\n</code></pre>', body)
        self.assertRegex(body, r'<script defer src="/static/js/diagram-render\.js\?v=[\w.-]+"')
        self.assertRegex(body, r'<script defer src="/static/js/diagram-draw\.js\?v=[\w.-]+"')
        self.assertNotIn("code-highlight.js", body)

    def test_shared_code_loads_the_script_for_its_syntax_tones(self):
        doc = self._share_doc(consensus_md="Run this:\n\n```python\nprint(1)\n```\n\nDone.")
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            body = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id)).text
        self.assertIn('<pre><code class="language-python">print(1)\n</code></pre>', body)
        self.assertRegex(body, r'<script defer src="/static/js/code-highlight\.js\?v=[\w.-]+"')
        self.assertNotIn("diagram-render.js", body)

    def test_private_share_requires_owner_and_is_never_publicly_cached(self):
        doc = self._share_doc(visibility="private", owner_uid="owner-1")
        path = "/s/%s-%s" % (doc["slug"], self.share_id)
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router, "verify_user_token", return_value=""):
            denied = self.client.get(path)
        self.assertEqual(denied.status_code, 403)
        self.assertNotIn("Photosynthese wandelt", denied.text)
        # The owner from a mail link logs in and comes straight back.
        # Always the canonical path, whatever slug the link carried.
        self.assertIn('href="/app?next=/s/%s"' % self.share_id, denied.text)
        self.assertIn("Log in to view", denied.text)
        self.assertNotIn("Sign in", denied.text)

        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router, "extract_id_token", return_value="token"), \
                patch.object(share_router, "verify_user_token", return_value="someone-else"):
            other = self.client.get(path)
        self.assertEqual(other.status_code, 403)
        self.assertIn("belongs to another account", other.text)
        self.assertNotIn("/app?next=", other.text)

        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router, "extract_id_token", return_value="token"), \
                patch.object(share_router, "verify_user_token", return_value="owner-1"):
            allowed = self.client.get(path)
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.headers["Cache-Control"], "private, no-store")
        self.assertIn("· Private", allowed.text)
        self.assertNotIn("Report this page", allowed.text)
        self.assertIn("noindex, nofollow", allowed.headers["X-Robots-Tag"])

    def test_differences_cards_and_toggle_rendered(self):
        doc = self._share_doc(differences_data={
            "claims": [],
            "differences": [{
                "claim": "Die Modelle widersprechen sich bei der Hauptstadt.",
                "type": "contradiction",
                "positions": [
                    {"stance": "Paris ist die Hauptstadt.", "models": ["OpenAI", "Gemini"], "quote": "Paris"},
                    {"stance": "Lyon ist die Hauptstadt.", "models": ["Grok"], "quote": "Lyon"},
                ],
                "verify": "Offizielle Quelle prüfen.",
            }],
            "best_model": "OpenAI",
            "models_compared": ["OpenAI", "Gemini", "Grok"],
        })
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertIn("toggleDifferencesView", body)
        self.assertIn("Die Modelle widersprechen sich bei der Hauptstadt.", body)
        self.assertIn("1 notable difference", body)
        self.assertIn("1 contradiction", body)
        self.assertIn("across 3 models", body)
        self.assertIn("Worth verifying: Offizielle Quelle prüfen.", body)
        # The app's card: the sides under one another, the other one after
        # "In contrast" (no "vs").
        self.assertIn('<div class="diff-position-lead">In contrast</div>', body)
        self.assertNotIn('diff-versus-mark', body)
        self.assertIn("Report this page", body)

    def test_differences_fallback_text_rendered(self):
        doc = self._share_doc(differences_data=None, differences_text="**Unterschied:** nur Detailfragen.")
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertIn("toggleDifferencesView", body)
        self.assertIn("<strong>Unterschied:</strong>", body)

    def test_structured_empty_differences_do_not_render_legacy_credibility_text(self):
        doc = self._share_doc(
            differences_data={
                "claims": [],
                "differences": [],
                "best_model": "OpenAI",
                "models_compared": ["OpenAI", "Gemini"],
                "agreement": {"score": 96, "level": "very"},
            },
            differences_text=(
                "The consensus answer is **very** credible.\n\n"
                "_____________\n\n"
                "- No substantive contradictions between the responses.\n\n"
                "BestModel: OpenAI"
            ),
        )
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))

        body = response.text
        self.assertIn("no notable differences found", body)
        self.assertIn('<span class="share-best-model-label">Best answer</span>OpenAI', body)
        self.assertNotIn("very</strong> credible", body)
        self.assertNotIn("No substantive contradictions between the responses", body)

    def test_best_model_line_is_found_in_time_that_grows_with_the_text(self):
        import time

        pattern = share_router._BEST_MODEL_RE
        for text, name, rest in (
            ("Text.\n\n  **BestModel**: Grok  \n\nMore.", "Grok", "Text.\n\n\n\nMore."),
            ("best model -\nGemini 3 Pro\r\nMore.", "Gemini 3 Pro", "\nMore."),
            ("A\nBestModel:\nB", "B", "A\n"),
            ("A\nBestModel:", "", "A\n"),
        ):
            match = pattern.search(text)
            self.assertEqual((match.group(1) or "").strip(), name, text)
            self.assertEqual(pattern.sub("", text), rest, text)
        self.assertIsNone(pattern.search("The best model here is unclear."))

        started = time.perf_counter()
        for text in (
            "x" + "\n" * 50_000 + "y",
            "\n" + " " * 50_000 + "y",
            "BestModel: a" + " " * 50_000 + "b" + " " * 50_000 + "\r",
            "Best" + " \n" * 30_000 + "Model" + "\n " * 30_000,
        ):
            pattern.sub("", text)
        self.assertLess(time.perf_counter() - started, 2)

    def test_related_questions_section_rendered(self):
        doc = self._share_doc()
        related = [
            {"path": "/s/solar-abc", "question": "Are solar panels worth it?", "models_count": 4},
        ]
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_related_shares", return_value=related):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertIn("Related questions", body)
        self.assertIn("Are solar panels worth it?", body)
        self.assertIn("/s/solar-abc", body)
        self.assertIn("4 models compared", body)

    def test_related_questions_section_hidden_when_empty(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_related_shares", return_value=[]):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertNotIn("Related questions", response.text)

    def test_watch_history_renders_inline_svg_and_events(self):
        doc = self._share_doc()
        points = [
            {"ts": datetime(2026, 7, 1, tzinfo=timezone.utc), "agreement_score": 54,
             "verdict": "partially", "changed": False, "severity": "minor", "change_summary": ""},
            {"ts": datetime(2026, 7, 8, tzinfo=timezone.utc), "agreement_score": 76,
             "verdict": "mostly", "changed": True, "severity": "major",
             "change_summary": "The central recommendation changed."},
        ]
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=points):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        # The curve stays for wide screens (CSS hides it on a phone); every
        # point jumps to its entry in the timeline.
        self.assertIn('class="watch-chart"', body)
        self.assertIn("M 38.0", body)
        self.assertIn("The answer changed", body)
        self.assertIn("The central recommendation changed.", body)
        self.assertIn('href="#watch-run-check-1"', body)
        self.assertIn('id="watch-run-check-1"', body)
        self.assertIn("Watch started", body)
        self.assertNotIn(
            "The latest answer is shown below. We compare every check with the previous result",
            body,
        )

    def test_watch_page_leaves_the_position_map_out(self):
        """The map, its Direction Shift and the model table were the noise
        that hid what a Watch is for; the page shows the answer and its changes."""
        doc = self._share_doc()
        position_map = {
            "schema_version": 1,
            "shift_score": 50,
            "shift_label": "Turning",
            "center": ["Adopt now"],
            "models": [
                {"provider": "OpenAI", "movement_score": 100, "moved": True,
                 "summary": "Recommended adoption timeline: Wait"},
                {"provider": "Gemini", "movement_score": 0, "moved": False, "summary": ""},
            ],
            "dimensions": [{
                "label": "Recommended adoption timeline", "type": "contradiction",
                "positions": [
                    {"stance": "Adopt now", "models": ["Gemini"]},
                    {"stance": "Wait", "models": ["OpenAI"]},
                ],
            }],
        }
        points = [{
            "ts": datetime(2026, 7, 8, tzinfo=timezone.utc), "agreement_score": 62,
            "verdict": "partially", "changed": True, "severity": "major",
            "change_summary": "Recommendation changed.", "opinion_map": position_map,
        }]
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=points):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertNotIn("Position Map", body)
        self.assertNotIn("Direction Shift", body)
        self.assertNotIn("Cite this answer", body)
        self.assertIn("Watch started", body)

    def test_active_watch_page_shows_run_metadata_before_history_exists(self):
        doc = self._share_doc()
        now = datetime(2026, 7, 12, 8, 30, tzinfo=timezone.utc)
        meta = {
            "status": "active", "interval": "weekly",
            "last_run_at": now, "next_run_at": now + timedelta(days=7),
            "created_at": now - timedelta(days=14),
        }
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertIn('class="wp-dot is-active"', body)
        self.assertIn("Watch · checked weekly", body)
        self.assertIn("next check Jul 19", body)
        self.assertIn("Current answer", body)

    def test_watch_page_leads_straight_to_the_pages_it_names(self):
        """Watchers want to look for themselves: the pages the answer names sit
        above it as direct links, and the names in the text lead to them."""
        sources = [
            {"id": "S1", "url": "https://www.idealo.de/preisvergleich/OffersOfProduct/1",
             "title": "Adios Pro 4 ab 149,95 € - idealo"},
            {"id": "S2", "url": "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x",
             "title": "billiger.de"},
        ]
        doc = self._share_doc(consensus_md="Setze einen Preisalarm bei Idealo.", sources=sources)
        meta = {"status": "active", "interval": "daily",
                "next_run_at": datetime(2026, 10, 13, 7, tzinfo=timezone.utc)}
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta):
            body = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id)).text
        self.assertIn("Direct links", body)
        links = body.split('class="wp-links"')[1].split("</section>")[0]
        self.assertIn('href="https://www.idealo.de/preisvergleich/OffersOfProduct/1"', links)
        self.assertIn("Adios Pro 4 ab 149,95 €", links)
        self.assertNotIn("billiger.de", links)
        self.assertLess(body.index('class="wp-links"'), body.index('class="wp-answer"'))
        self.assertIn('class="wp-ref"', body)
        # A plain share page (no watch) keeps its answer as it was.
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=None):
            plain = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id)).text
        self.assertNotIn("wp-ref", plain)
        self.assertNotIn("Direct links", plain)

    def test_a_rephrased_check_reads_as_stable_on_the_watch_page(self):
        """Every completed check used to raise the change badge, because the
        Judge flags a rewritten qualification as `changed` too. The badge
        follows the grade, and the Judge's sentence moves into a quiet line."""
        doc = self._share_doc(
            consensus_md="Original immutable answer.",
            differences_data={"agreement": {"score": 71}},
        )
        first = datetime(2026, 7, 14, 8, 0, tzinfo=timezone.utc)
        now = datetime(2026, 7, 21, 8, 0, tzinfo=timezone.utc)
        run_id = "abcdef1234567890"
        points = [
            {"run_id": "0123456789abcdef", "ts": first, "agreement_score": 84,
             "changed": False, "severity": "minor", "trigger": "stable",
             "change_summary": "", "has_snapshot": True, "opinion_map": None},
            {"run_id": run_id, "ts": now, "agreement_score": 82,
             # The trigger a check of this kind was written with before the rule
             # was tightened; the page must not take it at face value.
             "changed": True, "severity": "minor", "trigger": "changed",
             "change_summary": "A qualification was rephrased.",
             "has_snapshot": True, "opinion_map": None},
        ]
        version = {
            "run_id": run_id, "ts": now, "consensus_md": "Latest watched answer.",
            "differences_data": {"agreement": {"score": 82}},
            "differences_text": "", "sources": [],
            "included_models": ["OpenAI", "Google Gemini"],
            "consensus_model": "OpenAI", "answered_at": now.isoformat(),
        }
        meta = {
            "status": "active", "interval": "weekly", "last_run_at": now,
            "next_run_at": now + timedelta(days=7), "last_successful_run_id": run_id,
        }
        path = "/s/%s-%s" % (doc["slug"], self.share_id)
        with patch.object(share_router.snapshots, "get_share", return_value=doc),                 patch.object(share_router.snapshots, "list_watch_history", return_value=points),                 patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta),                 patch.object(share_router.snapshots, "get_watch_version", return_value=version):
            current = self.client.get(path)
        self.assertIn("Unchanged since Jul 14", current.text)
        self.assertIn("Checked: same answer, new wording", current.text)
        self.assertNotIn("The answer changed", current.text)
        self.assertNotIn("Changed on", current.text)

    def test_watch_page_renders_latest_version_without_mutating_shared_baseline(self):
        doc = self._share_doc(
            consensus_md="Original immutable answer.",
            differences_data={"agreement": {"score": 71}},
            source_verification={"job_id": "original-chat-check", "status": "complete"},
        )
        now = datetime(2026, 7, 21, 8, 0, tzinfo=timezone.utc)
        run_id = "abcdef1234567890"
        points = [{
            "run_id": run_id, "ts": now, "agreement_score": 82,
            "changed": True, "severity": "major", "trigger": "changed",
            "change_summary": "The recommendation changed.", "has_snapshot": True,
            "baseline_changed": True, "baseline_summary": "The recommendation changed.",
            "opinion_map": None,
        }]
        version = {
            "run_id": run_id, "ts": now, "consensus_md": "Latest watched answer.",
            "source_verification": {"job_id": "accidental-watch-check", "status": "queued"},
            "differences_data": {"agreement": {"score": 82}},
            "differences_text": "", "sources": [{"id": "S1", "title": "Current source", "url": "https://current.test"}],
            "included_models": ["OpenAI", "Google Gemini"],
            "consensus_model": "OpenAI", "answered_at": now.isoformat(),
        }
        meta = {
            "status": "active", "interval": "weekly", "last_run_at": now,
            "next_run_at": now + timedelta(days=7), "last_successful_run_id": run_id,
        }
        path = "/s/%s-%s" % (doc["slug"], self.share_id)
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=points), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta), \
                patch.object(share_router.snapshots, "get_watch_version", return_value=version):
            current = self.client.get(path)
            original = self.client.get(path + "?version=original")
            historical = self.client.get(path + "?version=" + run_id)
        for page in (current, original, historical):
            self.assertEqual(page.status_code, 200)
            self.assertNotIn("original-chat-check", page.text)
            self.assertNotIn("accidental-watch-check", page.text)
            self.assertNotIn('/source-check?version=', page.text)
            self.assertNotIn('Verify sources', page.text)
            self.assertNotIn('data-source-verification=', page.text)
            self.assertNotIn('id="shareSourceVerificationReport"', page.text)
        self.assertIn("Latest watched answer.", current.text)
        self.assertNotIn("Original immutable answer.", current.text)
        self.assertIn("Changed on Jul 21", current.text)
        self.assertIn("How the 2 models compared", current.text)
        self.assertIn("Current source", current.text)
        self.assertIn("2026-07-21", current.text)
        self.assertIn('id="shareSources"', current.text)
        self.assertIn('href="https://current.test"', current.text)
        self.assertIn("Original immutable answer.", original.text)
        self.assertNotIn("Latest watched answer.", original.text)
        self.assertIn("Answer from Jul 21", original.text)
        self.assertIn("2026-06-11", original.text)
        self.assertIn("max-age=60", current.headers["Cache-Control"])
        # Historical versions never change, but their publication can be
        # revoked: no long-lived or immutable caching for them either.
        for page in (current, original, historical):
            self.assertEqual(page.headers["Cache-Control"], share_router.SHARE_CACHE_CONTROL)
            self.assertNotIn("immutable", page.headers["Cache-Control"])
        self.assertEqual(doc["consensus_md"], "Original immutable answer.")

    def test_watch_historical_version_uses_only_its_full_snapshot_metadata(self):
        doc = self._share_doc(
            consensus_md="Original answer.",
            differences_data={"agreement": {"score": 11}, "models_compared": ["OpenAI"]},
            sources=[{"id": "S1", "title": "Original source", "url": "https://original.test"}],
            included_models=["OpenAI: original-model"],
            consensus_model="Original judge",
        )
        old_id, new_id = "11111111abcdefaa", "22222222abcdefbb"
        old_ts = datetime(2026, 7, 2, 9, 0, tzinfo=timezone.utc)
        new_ts = datetime(2026, 7, 20, 9, 0, tzinfo=timezone.utc)
        points = [
            {"run_id": old_id, "ts": old_ts, "agreement_score": 42, "changed": False,
             "severity": "", "change_summary": "", "has_snapshot": True, "opinion_map": None},
            {"run_id": new_id, "ts": new_ts, "agreement_score": 91, "changed": True,
             "severity": "major", "change_summary": "New movement", "has_snapshot": True, "opinion_map": None},
        ]
        old_version = {
            "run_id": old_id, "ts": old_ts, "consensus_md": "Historical answer only.",
            "differences_data": {"agreement": {"score": 42}, "models_compared": ["Gemini", "Grok"]},
            "differences_text": "Historical differences only.",
            "sources": [{"id": "S1", "title": "Historical source", "url": "https://historical.test"}],
            "included_models": ["Google Gemini: historic", "Grok: historic"],
            "consensus_model": "Historical judge", "answered_at": old_ts.isoformat(),
        }
        meta = {"status": "active", "interval": "weekly", "last_successful_run_id": new_id}
        path = "/s/%s-%s?version=%s" % (doc["slug"], self.share_id, old_id)
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=points), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta), \
                patch.object(share_router.snapshots, "get_watch_version", return_value=old_version):
            response = self.client.get(path)
        body = response.text
        self.assertIn("Historical answer only.", body)
        self.assertIn("Answer from Jul 2", body)
        self.assertIn("Historical source", body)
        self.assertIn("How the 2 models compared", body)
        self.assertIn("2026-07-02", body)
        self.assertIn("Google Gemini historic &middot; Grok historic", body)
        self.assertNotIn("original-model", body)
        self.assertNotIn("Original source", body)

    def test_missing_current_full_version_falls_back_consistently_to_original(self):
        doc = self._share_doc(
            consensus_md="Original fallback answer.",
            differences_data={"agreement": {"score": 17}, "models_compared": ["OpenAI"]},
            sources=[{"id": "S1", "title": "Baseline source", "url": "https://baseline.test"}],
            included_models=["OpenAI: baseline"],
            consensus_model="Baseline judge",
            latest_watch_run_id="abcdef1234567890",
        )
        point = {"run_id": "abcdef1234567890", "ts": datetime(2026, 7, 21, tzinfo=timezone.utc),
                 "agreement_score": 99, "changed": True, "severity": "major",
                 "change_summary": "Legacy compact change", "has_snapshot": False, "opinion_map": None}
        meta = {"status": "active", "interval": "weekly", "last_successful_run_id": point["run_id"]}
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=[point]), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta), \
                patch.object(share_router.snapshots, "get_watch_version", return_value=None):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertIn("Latest version unavailable", body)
        self.assertIn("Original fallback answer.", body)
        self.assertIn("Baseline source", body)
        self.assertIn("OpenAI baseline", body)
        self.assertIn("First answer", body)
        # The page shows the original answer, so it must not claim a change.
        self.assertNotIn("Changed on", body)

    def test_legacy_compact_history_without_version_pointer_keeps_original_snapshot(self):
        doc = self._share_doc(
            consensus_md="Legacy original answer.",
            differences_data={"agreement": {"score": 33}, "models_compared": ["OpenAI"]},
            sources=[{"id": "S1", "title": "Legacy baseline source", "url": "https://legacy.test"}],
            included_models=["OpenAI: legacy-baseline"],
        )
        point = {"run_id": "legacy001", "ts": datetime(2025, 12, 1, tzinfo=timezone.utc),
                 "agreement_score": 88, "changed": True, "severity": "major",
                 "change_summary": "Compact-only history", "has_snapshot": False, "opinion_map": None}
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=[point]), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=None), \
                patch.object(share_router.snapshots, "get_watch_version") as get_version:
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertIn("Legacy original answer.", body)
        self.assertIn("Legacy baseline source", body)
        self.assertNotIn("Latest version unavailable", body)
        get_version.assert_not_called()

    def test_watch_page_shows_the_next_check_in_local_time(self):
        doc = self._share_doc()
        next_run = datetime(2026, 7, 19, 7, 0, tzinfo=timezone.utc)
        meta = {
            "status": "active", "interval": "weekly", "run_time": "09:00",
            "timezone": "Europe/Berlin", "next_run_at": next_run,
        }
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertIn("next check Jul 19", response.text)

    def test_rendered_citation_contains_canonical_url(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        canonical = "%s/s/%s-%s" % (share_router.SITE_URL, doc["slug"], self.share_id)
        self.assertIn("Retrieved from %s" % canonical, body)
        self.assertIn('rel="canonical" href="%s"' % canonical, body)
        self.assertIn("copyCitationBtn", body)

    def test_noindex_page_has_seo_tags_and_cache_control(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertEqual(response.status_code, 200)
        self.assertIn("noindex", response.headers.get("X-Robots-Tag", ""))
        self.assertEqual(
            response.headers.get("Cache-Control"),
            "public, max-age=60, s-maxage=60, stale-while-revalidate=60",
        )
        body = response.text
        self.assertIn('property="og:title"', body)
        self.assertIn('name="twitter:card"', body)
        self.assertIn('name="description"', body)
        self.assertIn('"@type": "Article"', body)
        self.assertIn('"citation"', body)
        self.assertIn("https://example.org/a", body)

    def test_indexed_page_gets_index_follow(self):
        doc = self._share_doc(indexed=True)
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertEqual(response.headers.get("X-Robots-Tag"), "index, follow")
        self.assertIn('content="index, follow"', response.text)
        # selbst-kanonisch
        canonical = "%s/s/%s-%s" % (share_router.SITE_URL, doc["slug"], self.share_id)
        self.assertIn('rel="canonical" href="%s"' % canonical, response.text)

    def test_noindex_duplicate_points_canonical_to_indexed_share(self):
        doc = self._share_doc(question_hash="qh-1")
        target = {"share_id": snapshots.generate_share_id(), "slug": "anderer-slug", "created_key": ""}
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "find_canonical_share",
                             return_value=target) as mocked:
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        mocked.assert_called_once_with("qh-1")
        body = response.text
        canonical = "%s/s/%s-%s" % (share_router.SITE_URL, target["slug"], target["share_id"])
        own_url = "%s/s/%s-%s" % (share_router.SITE_URL, doc["slug"], self.share_id)
        self.assertIn('rel="canonical" href="%s"' % canonical, body)
        # Zitation bleibt auf der eigenen URL, nur das rel=canonical dedupliziert
        self.assertIn("Retrieved from %s" % own_url, body)
        self.assertIn("noindex", response.headers.get("X-Robots-Tag", ""))

    def test_sitemap_shares_lists_only_indexed(self):
        urls = [{"path": "/s/frage-eins-abc", "lastmod": "2026-06-10"}]
        with patch.object(share_router.snapshots, "list_indexed_share_urls", return_value=urls):
            response = self.client.get("/sitemap-shares.xml")
        self.assertEqual(response.status_code, 200)
        self.assertIn("application/xml", response.headers.get("content-type", ""))
        body = response.text
        self.assertIn("<loc>%s/s/frage-eins-abc</loc>" % share_router.SITE_URL, body)
        self.assertIn("<lastmod>2026-06-10</lastmod>", body)

    def test_questions_hub_lists_indexed_shares(self):
        entries = [{
            "path": "/s/frage-eins-abc",
            "question": "Frage eins?",
            "score": None,
            "model_count": 0,
            "contradiction_count": 0,
            "is_watch": True,
            "watch": {"tone": "steady", "headline": "Unchanged since Sep 24", "active": True},
            "date_display": "Jul 2026",
            "sort_date": "2026-07-02",
        }, {
            "path": "/s/frage-zwei-def",
            "question": "Frage zwei?",
            "score": None,
            "model_count": 0,
            "contradiction_count": 0,
            "is_watch": True,
            "watch": {"tone": "paused", "headline": "Paused · last checked Oct 1", "active": False},
            "date_display": "Oct 2026",
            "sort_date": "2026-10-01",
        }, {
            "path": "/s/frage-drei-ghi",
            "question": "Frage drei?",
            "score": 82,
            "model_count": 5,
            "contradiction_count": 1,
            "is_watch": False,
            "watch": None,
            "date_display": "Jun 2026",
            "sort_date": "2026-06-02",
        }]
        with patch.object(share_router.snapshots, "list_hub_shares", return_value=entries):
            response = self.client.get("/questions")
        self.assertEqual(response.status_code, 200)
        body = response.text
        self.assertIn('href="/s/frage-eins-abc"', body)
        self.assertIn("Frage eins?", body)
        # A question is the asker's words: a German page keeps them as they are.
        self.assertIn('<span class="hub-question" data-i18n-skip>Frage eins?</span>', body)
        self.assertIn('content="index, follow"', body)
        self.assertIn('rel="canonical" href="https://www.consens.io/questions"', body)
        self.assertIn('"@type": "CollectionPage"', body)
        # Only a Watch that is still checked counts as tracked, and a Watch
        # row says what its page leads with instead of a score.
        self.assertIn("1 tracked over time", body)
        self.assertNotIn("Tracked<", body)
        self.assertIn("Unchanged since Sep 24", body)
        self.assertIn("Paused · last checked Oct 1", body)
        self.assertEqual(body.count('class="hub-score '), 1)
        self.assertIn('<span class="hub-score is-high"><b>82/100</b> agreement</span>', body)

    def test_questions_hub_survives_backend_failure(self):
        with patch.object(share_router.snapshots, "list_hub_shares",
                          side_effect=RuntimeError("firestore down")):
            response = self.client.get("/questions")
        self.assertEqual(response.status_code, 200)
        self.assertIn("Nothing here yet", response.text)

    def test_report_endpoint_maps_share_errors(self):
        with patch.object(share_router.snapshots, "report_share", return_value=1) as mocked:
            response = self.client.post(
                "/api/share/%s/report" % self.share_id, json={"reason": "spam"})
        self.assertEqual(response.status_code, 200)
        mocked.assert_called_once_with(self.share_id, "spam")

        with patch.object(share_router.snapshots, "report_share",
                          side_effect=ShareError("not_found", "Share not found.")):
            response = self.client.post(
                "/api/share/%s/report" % self.share_id, json={"reason": "spam"})
        self.assertEqual(response.status_code, 404)


class ShareApiRouteTests(unittest.TestCase):
    """Auth-gated Share-API-Routen mit gemockter Token-Verifikation."""

    @classmethod
    def setUpClass(cls):
        app = FastAPI()
        app.state.limiter = limiter
        app.include_router(share_router.router)
        cls.client = TestClient(app)
        cls.share_id = snapshots.generate_share_id()

    def _auth_patches(self, uid="user-1"):
        return (
            patch.object(share_router, "extract_id_token", return_value="tok"),
            patch.object(share_router, "verify_user_token", return_value=uid),
        )

    def test_my_shares_requires_auth(self):
        with patch.object(share_router, "extract_id_token", return_value=None):
            response = self.client.get("/api/my/shares")
        self.assertEqual(response.status_code, 401)

    def test_my_shares_returns_owner_list(self):
        shares = [{"share_id": self.share_id, "path": "/s/slug-%s" % self.share_id,
                   "question": "Q?", "status": "active", "created_at": ""}]
        token_patch, verify_patch = self._auth_patches()
        with token_patch, verify_patch, \
                patch.object(share_router.snapshots, "list_shares_for_owner_page",
                             return_value={"items": shares, "has_more": True,
                                           "next_cursor": self.share_id}) as mocked:
            response = self.client.get("/api/my/shares?cursor=abc")
        self.assertEqual(response.status_code, 200)
        mocked.assert_called_once_with("user-1", cursor="abc")
        data = response.json()
        self.assertEqual(data["shares"], shares)
        self.assertTrue(data["has_more"])
        self.assertEqual(data["next_cursor"], self.share_id)
        self.assertEqual(data["site_url"], share_router.SITE_URL)

    def test_delete_share_revokes_for_owner(self):
        token_patch, verify_patch = self._auth_patches()
        with token_patch, verify_patch, \
                patch.object(share_router, "is_user_admin", return_value=False), \
                patch.object(share_router.snapshots, "revoke_share") as mocked:
            response = self.client.delete("/api/share/%s" % self.share_id)
        self.assertEqual(response.status_code, 200)
        mocked.assert_called_once_with(self.share_id, "user-1", is_admin=False)

    def test_delete_share_maps_share_errors(self):
        token_patch, verify_patch = self._auth_patches()
        with token_patch, verify_patch, \
                patch.object(share_router, "is_user_admin", return_value=False), \
                patch.object(share_router.snapshots, "revoke_share",
                             side_effect=ShareError("forbidden", "You can only revoke your own shares.")):
            response = self.client.delete("/api/share/%s" % self.share_id)
        self.assertEqual(response.status_code, 403)


class AdminShareRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app = FastAPI()
        app.state.limiter = limiter
        app.include_router(admin_router.router)
        cls.client = TestClient(app)
        cls.share_id = snapshots.generate_share_id()

    def _admin_patches(self, is_admin=True):
        return (
            patch.object(admin_router, "extract_id_token", return_value="tok"),
            patch.object(admin_router, "verify_user_token", return_value="admin-1"),
            patch.object(admin_router, "is_user_admin", return_value=is_admin),
        )

    def test_list_requires_admin(self):
        token_patch, verify_patch, admin_patch = self._admin_patches(is_admin=False)
        with token_patch, verify_patch, admin_patch:
            response = self.client.get("/api/admin/shares")
        self.assertEqual(response.status_code, 403)

    def test_list_passes_filter(self):
        token_patch, verify_patch, admin_patch = self._admin_patches()
        with token_patch, verify_patch, admin_patch, \
                patch.object(admin_router, "snapshots_site_url", return_value="https://x"), \
                patch.object(admin_router.snapshots, "list_shares_for_admin_page",
                             return_value={"items": [], "has_more": False,
                                           "next_cursor": None}) as mocked:
            response = self.client.get("/api/admin/shares")
            self.assertEqual(response.status_code, 200)
            mocked.assert_called_with(only_reported=True, cursor="", max_items=200)

            response = self.client.get("/api/admin/shares?filter=all&cursor=abc&limit=50")
            self.assertEqual(response.status_code, 200)
            mocked.assert_called_with(only_reported=False, cursor="abc", max_items=50)
            self.assertFalse(response.json()["has_more"])

    def test_moderate_forwards_action_and_indexed(self):
        token_patch, verify_patch, admin_patch = self._admin_patches()
        result = {"status": "blocked", "indexed": False, "index_eligible": True}
        with token_patch, verify_patch, admin_patch, \
                patch.object(admin_router.snapshots, "moderate_share",
                             return_value=result) as mocked:
            response = self.client.post(
                "/api/admin/shares/%s/moderate" % self.share_id,
                json={"action": "block"})
        self.assertEqual(response.status_code, 200)
        mocked.assert_called_once_with(
            self.share_id,
            action="block",
            indexed=None,
            actor_uid="admin-1",
            source="admin_ui",
        )
        self.assertEqual(response.json()["share"]["share_status"], "blocked")

    def test_moderate_validates_indexed_type_and_maps_errors(self):
        token_patch, verify_patch, admin_patch = self._admin_patches()
        with token_patch, verify_patch, admin_patch:
            response = self.client.post(
                "/api/admin/shares/%s/moderate" % self.share_id,
                json={"indexed": "yes"})
            self.assertEqual(response.status_code, 400)

            with patch.object(admin_router.snapshots, "moderate_share",
                              side_effect=ShareError("not_found", "Share not found.")):
                response = self.client.post(
                    "/api/admin/shares/%s/moderate" % self.share_id,
                    json={"action": "block"})
            self.assertEqual(response.status_code, 404)

    def test_delete_requires_admin_and_hard_deletes(self):
        token_patch, verify_patch, admin_patch = self._admin_patches(is_admin=False)
        with token_patch, verify_patch, admin_patch:
            response = self.client.delete("/api/admin/shares/%s" % self.share_id)
        self.assertEqual(response.status_code, 403)

        token_patch, verify_patch, admin_patch = self._admin_patches()
        deleted = {
            "share_id": self.share_id,
            "watches_deleted": 1,
            "followers_deleted": 2,
            "history_deleted": 3,
        }
        with token_patch, verify_patch, admin_patch, \
                patch.object(admin_router.snapshots, "hard_delete_share",
                             return_value=deleted) as mocked:
            response = self.client.delete("/api/admin/shares/%s" % self.share_id)
        self.assertEqual(response.status_code, 200)
        mocked.assert_called_once_with(self.share_id)
        self.assertEqual(response.json()["deleted"], deleted)

    def test_delete_maps_missing_share(self):
        token_patch, verify_patch, admin_patch = self._admin_patches()
        with token_patch, verify_patch, admin_patch, \
                patch.object(admin_router.snapshots, "hard_delete_share",
                             side_effect=ShareError("not_found", "Share not found.")):
            response = self.client.delete("/api/admin/shares/%s" % self.share_id)
        self.assertEqual(response.status_code, 404)


class IndexingRequestTests(unittest.TestCase):
    """Self-Service-Nominierung fuer den Google-Index (nur Flag, nie indexed)."""

    def setUp(self):
        self.db = FakeDb()
        self.uid = "user-1"
        snapshots.invalidate_share_cache()
        self.share_id = snapshots.generate_share_id()
        doc = make_pending(self.uid)
        doc.update({
            "status": "active", "slug": "test-slug", "visibility": "public",
            "indexed": False, "index_eligible": True, "reports_count": 0,
        })
        self.db.stores[snapshots.SHARES_COLLECTION][self.share_id] = doc

    def test_owner_can_request_and_withdraw(self):
        state = snapshots.request_share_indexing(self.share_id, self.uid, want=True, db=self.db)
        self.assertEqual(state, {"indexed": False, "index_requested": True, "index_eligible": True})
        stored = self.db.stores[snapshots.SHARES_COLLECTION][self.share_id]
        self.assertTrue(stored["index_requested"])
        self.assertTrue(stored["needs_review"])
        self.assertFalse(stored["indexed"])  # nie automatisch indexieren

        state = snapshots.request_share_indexing(self.share_id, self.uid, want=False, db=self.db)
        self.assertFalse(state["index_requested"])
        stored = self.db.stores[snapshots.SHARES_COLLECTION][self.share_id]
        self.assertFalse(stored["index_requested"])
        self.assertFalse(stored["needs_review"])

    def test_indexing_request_is_fenced_during_account_deletion(self):
        self.db.stores["account_deletion_jobs"][self.uid] = {"status": "pending"}

        with self.assertRaises(snapshots.persistence_guard.AccountDeletionInProgress):
            snapshots.request_share_indexing(self.share_id, self.uid, want=True, db=self.db)

        self.assertFalse(
            self.db.stores[snapshots.SHARES_COLLECTION][self.share_id].get("index_requested", False)
        )

    def test_only_owner_public_active_can_request(self):
        with self.assertRaisesRegex(ShareError, "own pages"):
            snapshots.request_share_indexing(self.share_id, "intruder", db=self.db)
        self.db.stores[snapshots.SHARES_COLLECTION][self.share_id]["visibility"] = "private"
        with self.assertRaisesRegex(ShareError, "public pages"):
            snapshots.request_share_indexing(self.share_id, self.uid, db=self.db)
        self.db.stores[snapshots.SHARES_COLLECTION][self.share_id]["visibility"] = "public"
        self.db.stores[snapshots.SHARES_COLLECTION][self.share_id]["status"] = "blocked"
        with self.assertRaisesRegex(ShareError, "active pages"):
            snapshots.request_share_indexing(self.share_id, self.uid, db=self.db)

    def test_already_indexed_returns_state_without_new_request(self):
        self.db.stores[snapshots.SHARES_COLLECTION][self.share_id]["indexed"] = True
        state = snapshots.request_share_indexing(self.share_id, self.uid, want=True, db=self.db)
        self.assertTrue(state["indexed"])
        self.assertFalse(state["index_requested"])
        self.assertNotIn("index_requested", self.db.stores[snapshots.SHARES_COLLECTION][self.share_id])

    def test_moderation_clears_open_request(self):
        snapshots.request_share_indexing(self.share_id, self.uid, want=True, db=self.db)
        snapshots.moderate_share(self.share_id, indexed=True, db=self.db)
        stored = self.db.stores[snapshots.SHARES_COLLECTION][self.share_id]
        self.assertTrue(stored["indexed"])
        self.assertFalse(stored["index_requested"])

    def test_indexing_request_route_requires_auth_and_owner(self):
        app = FastAPI()
        app.state.limiter = limiter
        app.include_router(share_router.router)
        client = TestClient(app)
        response = client.post("/api/share/%s/indexing-request" % self.share_id, json={})
        self.assertEqual(response.status_code, 401)
        with patch.object(share_router, "extract_id_token", return_value="token"), \
                patch.object(share_router, "verify_user_token", return_value=self.uid), \
                patch.object(share_router.snapshots, "request_share_indexing",
                             return_value={"indexed": False, "index_requested": True, "index_eligible": True}) as mocked:
            response = client.post("/api/share/%s/indexing-request" % self.share_id, json={"want": True})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["index_requested"])
        mocked.assert_called_once_with(self.share_id, self.uid, want=True)

    def test_sitemap_lastmod_prefers_last_watch_run(self):
        created = datetime(2026, 6, 1, tzinfo=timezone.utc)
        run = datetime(2026, 7, 15, tzinfo=timezone.utc)
        self.db.stores[snapshots.SHARES_COLLECTION][self.share_id].update({
            "indexed": True, "created_at": created, "last_watch_run_at": run,
        })
        urls = snapshots.list_indexed_share_urls(db=self.db)
        self.assertEqual(urls[0]["lastmod"], "2026-07-15")


class ApiRunPublishingServiceTests(unittest.TestCase):
    def setUp(self):
        self.db = FakeDb()
        self.uid = "admin-1"
        snapshots.invalidate_share_cache()

    def _run(self, **overrides):
        run = {
            "run_id": "a" * 32,
            "uid": self.uid,
            "status": "succeeded",
            "request": {
                "question": "Which energy storage technologies are most viable for a renewable electricity grid?"
            },
            "model_plan": {"consensus_model": "OpenAI"},
            "succeeded_at": datetime(2026, 7, 18, 10, 0, tzinfo=timezone.utc),
            "result": {
                "consensus_response": "Evidence-backed consensus. [S1] " + "x" * 650,
                "differences": "Minor differences.",
                "differences_data": {"claims": [], "differences": []},
                "model_answers": [
                    {
                        "provider": "OpenAI",
                        "model": "gpt-test",
                        "sources": [{"id": "S1", "title": "A", "url": "https://example.org/a"}],
                    },
                    {
                        "provider": "Anthropic",
                        "model": "claude-test",
                        "sources": [{"id": "S2", "title": "B", "url": "https://example.org/b"}],
                    },
                    {"provider": "Gemini", "model": "gemini-test", "sources": []},
                ],
            },
        }
        run.update(overrides)
        return run

    def test_api_run_publication_is_idempotent_and_skips_pending_results(self):
        run = self._run()
        first = snapshots.create_share_from_api_run(
            self.uid, run, db=self.db, consume_quota=lambda: True
        )
        second = snapshots.create_share_from_api_run(
            self.uid, run, db=self.db, consume_quota=lambda: self.fail("quota consumed twice")
        )

        self.assertTrue(first["created"])
        self.assertFalse(second["created"])
        self.assertEqual(first["share_id"], second["share_id"])
        self.assertTrue(snapshots.is_valid_share_id(first["share_id"]))
        share = self.db.stores[snapshots.SHARES_COLLECTION][first["share_id"]]
        self.assertEqual(share["source_api_run_id"], run["run_id"])
        self.assertEqual(share["visibility"], "public")
        self.assertTrue(share["index_eligible"])
        self.assertFalse(self.db.stores[snapshots.PENDING_COLLECTION])

    def test_account_deletion_tombstone_fences_api_run_publication(self):
        self.db.stores["account_deletion_jobs"][self.uid] = {"status": "pending"}

        with self.assertRaises(
            snapshots.persistence_guard.AccountDeletionInProgress
        ):
            snapshots.create_share_from_api_run(
                self.uid,
                self._run(),
                db=self.db,
                consume_quota=lambda: True,
            )

        self.assertFalse(self.db.stores[snapshots.SHARES_COLLECTION])

    def test_api_runs_never_receive_publisher_lineage(self):
        # There is no scheduled publisher; a stale publisher_mode flag on an
        # old run must not mark a new page as automation content.
        run = self._run(request={"question": "Why?", "publisher_mode": True})
        published = snapshots.create_share_from_api_run(
            self.uid, run, db=self.db, consume_quota=lambda: True
        )
        share = self.db.stores[snapshots.SHARES_COLLECTION][published["share_id"]]
        self.assertNotIn("publication_source", share)

    def test_api_run_requires_ownership_and_success(self):
        with self.assertRaisesRegex(ShareError, "Run not found"):
            snapshots.create_share_from_api_run(
                "other", self._run(), db=self.db, consume_quota=lambda: True
            )
        with self.assertRaisesRegex(ShareError, "Only succeeded"):
            snapshots.create_share_from_api_run(
                self.uid,
                self._run(status="running"),
                db=self.db,
                consume_quota=lambda: True,
            )

    def test_api_indexing_enforces_quality_dedup_and_audit(self):
        published = snapshots.create_share_from_api_run(
            self.uid, self._run(), db=self.db, consume_quota=lambda: True
        )
        share_id = published["share_id"]
        indexed = snapshots.set_api_share_indexing(
            share_id,
            self.uid,
            indexed=True,
            actor_key_id="f" * 64,
            db=self.db,
        )
        self.assertTrue(indexed["indexed"])
        self.assertEqual(indexed["review_source"], "consensus_api")
        self.assertEqual(indexed["reviewed_by_api_key_id"], "f" * 64)

        snapshots.set_api_share_indexing(
            share_id,
            self.uid,
            indexed=False,
            actor_key_id="f" * 64,
            db=self.db,
        )
        self.db.stores[snapshots.SHARES_COLLECTION][share_id]["index_eligible"] = False
        with self.assertRaisesRegex(ShareError, "quality gate"):
            snapshots.set_api_share_indexing(
                share_id,
                self.uid,
                indexed=True,
                actor_key_id="f" * 64,
                db=self.db,
            )

        current = self.db.stores[snapshots.SHARES_COLLECTION][share_id]
        current["index_eligible"] = True
        canonical_id = snapshots.generate_share_id()
        self.db.stores[snapshots.SHARES_COLLECTION][canonical_id] = {
            **current,
            "slug": "canonical",
            "indexed": True,
            "created_at": datetime(2026, 7, 1, tzinfo=timezone.utc),
            "source_api_run_id": "b" * 32,
        }
        with self.assertRaises(ShareError) as raised:
            snapshots.set_api_share_indexing(
                share_id,
                self.uid,
                indexed=True,
                actor_key_id="f" * 64,
                db=self.db,
            )
        self.assertEqual(raised.exception.code, "duplicate")
        self.assertEqual(raised.exception.details["canonical_share_id"], canonical_id)

    def test_api_indexing_is_fenced_during_account_deletion(self):
        published = snapshots.create_share_from_api_run(
            self.uid, self._run(), db=self.db, consume_quota=lambda: True
        )
        self.db.stores["account_deletion_jobs"][self.uid] = {"status": "pending"}

        with self.assertRaises(snapshots.persistence_guard.AccountDeletionInProgress):
            snapshots.set_api_share_indexing(
                published["share_id"],
                self.uid,
                indexed=True,
                actor_key_id="f" * 64,
                db=self.db,
            )

        self.assertFalse(
            self.db.stores[snapshots.SHARES_COLLECTION][published["share_id"]]["indexed"]
        )


class ShareSeoEnhancementTests(unittest.TestCase):
    """Scoreboard, datengeführte Description, dateModified und OG-Karte."""

    @classmethod
    def setUpClass(cls):
        app = FastAPI()
        app.state.limiter = limiter
        app.include_router(share_router.router)
        cls.client = TestClient(app)
        cls.share_id = snapshots.generate_share_id()

    def setUp(self):
        snapshots.invalidate_share_cache()
        for name in ("list_related_shares", "list_watch_history"):
            patcher = patch.object(share_router.snapshots, name, return_value=[])
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = patch.object(share_router.watch_service, "get_public_watch_meta", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _share_doc(self, **overrides):
        data = make_pending()
        data.update({
            "status": "active",
            "slug": "wie-funktioniert-photosynthese-in-pflanzen",
            "differences_data": {
                "claims": [],
                "differences": [{
                    "claim": "Widerspruch",
                    "type": "contradiction",
                    "positions": [
                        {"stance": "A", "models": ["OpenAI"], "quote": ""},
                        {"stance": "B", "models": ["Grok"], "quote": ""},
                    ],
                    "verify": "",
                }],
                "best_model": "",
                "models_compared": ["OpenAI", "Gemini", "Grok"],
                "agreement": {"score": 71, "level": "medium", "model_count": 3,
                              "major_contradictions": 1, "minor_contradictions": 0, "emphases": 0},
            },
        })
        data.update(overrides)
        return data

    def _history(self):
        return [
            {"ts": datetime(2026, 6, 20, tzinfo=timezone.utc), "agreement_score": 71,
             "verdict": "", "changed": False, "severity": "", "change_summary": "", "opinion_map": None},
            {"ts": datetime(2026, 7, 10, 8, 30, tzinfo=timezone.utc), "agreement_score": 55,
             "verdict": "", "changed": True, "severity": "major", "change_summary": "Flip.", "opinion_map": None},
        ]

    def test_scoreboard_teaser_and_data_led_description(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertIn("share-scoreboard", body)
        self.assertIn("diffTeaser", body)
        self.assertIn("3 AI models answered independently", body)
        self.assertIn("agreement 71/100", body)
        # Herkunft steht als benannte Sektion da, nicht als Kleingedrucktes.
        self.assertIn("About this consensus", body)
        self.assertIn("AI models can make mistakes", body)
        # A consensus answer still links the engine that built it.
        self.assertIn('class="share-about-link" href="/consensus-engine">How consensus works', body)

    def test_date_modified_uses_authoritative_display_version(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=self._history()):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        self.assertIn('"dateModified": "2026-06-11T10:00:00+00:00"', body)
        self.assertIn('"datePublished": "2026-06-11T10:00:00+00:00"', body)

    def test_citations_skip_redirect_urls_that_point_nowhere_readable(self):
        redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc123"
        doc = self._share_doc(sources=[
            {"id": "S1", "title": "belarc.com", "url": redirect},
            {"id": "S2", "title": "Pricing", "url": "https://docs.anthropic.com/pricing"},
        ])
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        # Sichtbar traegt die Quelle ihre echte Domain ...
        self.assertIn("d=belarc.com", body)
        # ... im JSON-LD steht sie aber nicht als zitierbare URL.
        self.assertIn('"citation": ["https://docs.anthropic.com/pricing"]', body)

    def test_tracked_page_shows_its_history_as_a_fact_not_only_as_a_chart(self):
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc),                 patch.object(share_router.snapshots, "list_watch_history", return_value=self._history()):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        body = response.text
        # Sichtbar im Scoreboard und lesbar im Suchergebnis: die Seite wird
        # nachgeprueft, sie ist keine einmalige Antwort.
        self.assertIn("Checked 2 times since Jun 20", body)
        self.assertIn("2 checks since 20 Jun 2026. ", body)

    def test_unscored_watch_check_keeps_its_change_and_version_link(self):
        doc = self._share_doc()
        history = self._history()
        history[-1].update(agreement_score=None, run_id="unscored12345678", has_snapshot=True)
        version = {
            "run_id": "unscored12345678", "ts": history[-1]["ts"],
            "consensus_md": "The latest unscored answer.",
            "differences_data": {"agreement": {"score": None, "coverage_status": "insufficient"}},
            "differences_text": "", "sources": [], "included_models": ["OpenAI", "Gemini"],
            "consensus_model": "OpenAI", "answered_at": history[-1]["ts"].isoformat(),
        }
        meta = {"status": "active", "interval": "weekly", "last_successful_run_id": version["run_id"]}
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=history), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta), \
                patch.object(share_router.snapshots, "get_watch_version", return_value=version):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertEqual(response.status_code, 200)
        self.assertIn("Changed on Jul 10", response.text)
        # The changed check is the version on screen, so it says so instead
        # of linking to itself.
        self.assertIn('id="watch-run-check-2"', response.text)
        self.assertIn("Shown above", response.text)
        self.assertNotIn('cy="None"', response.text)
        self.assertNotIn("None/100", response.text)

    def test_historical_version_does_not_claim_the_full_tracking_record(self):
        doc = self._share_doc()
        history = self._history()
        history[0]["run_id"] = "aaaaaaaa11111111"
        history[0]["has_snapshot"] = True
        history[1]["run_id"] = "bbbbbbbb22222222"
        history[1]["has_snapshot"] = True
        version = {
            "run_id": "aaaaaaaa11111111", "ts": history[0]["ts"],
            "consensus_md": "Aeltere Antwort.", "differences_data": doc["differences_data"],
            "differences_text": "", "sources": [], "included_models": ["OpenAI: gpt-test"],
            "consensus_model": "Anthropic", "answered_at": history[0]["ts"].isoformat(),
        }
        path = "/s/%s-%s?version=aaaaaaaa11111111" % (doc["slug"], self.share_id)
        with patch.object(share_router.snapshots, "get_share", return_value=doc),                 patch.object(share_router.snapshots, "list_watch_history", return_value=history),                 patch.object(share_router.snapshots, "get_watch_version", return_value=version):
            response = self.client.get(path)
        self.assertNotIn("checks since", response.text)

    def test_follow_form_only_on_active_public_watch_pages(self):
        doc = self._share_doc()
        meta = {
            "status": "active", "interval": "weekly", "run_weekday": "", "run_time": "",
            "timezone": "", "last_run_at": None, "next_run_at": None, "created_at": None,
        }
        with patch.object(share_router.snapshots, "get_share", return_value=doc), \
                patch.object(share_router.snapshots, "list_watch_history", return_value=self._history()), \
                patch.object(share_router.watch_service, "get_public_watch_meta", return_value=meta):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertIn("shareFollowForm", response.text)

        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
        self.assertNotIn("shareFollowForm", response.text)

    def test_og_card_route_and_meta(self):
        if not share_router.og_image.is_available():
            self.skipTest("Pillow/Font nicht verfuegbar")
        doc = self._share_doc()
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            page = self.client.get("/s/%s-%s" % (doc["slug"], self.share_id))
            og = self.client.get("/s/%s-%s/og.png" % (doc["slug"], self.share_id))
        self.assertIn("/og.png", page.text)
        self.assertIn("summary_large_image", page.text)
        self.assertEqual(og.status_code, 200)
        self.assertEqual(og.headers["content-type"], "image/png")
        self.assertTrue(og.content.startswith(b"\x89PNG"))
        self.assertEqual(og.headers["Cache-Control"], share_router.SHARE_CACHE_CONTROL)

    def test_og_card_404_for_private_pages(self):
        doc = self._share_doc(visibility="private")
        with patch.object(share_router.snapshots, "get_share", return_value=doc):
            response = self.client.get("/s/%s-%s/og.png" % (doc["slug"], self.share_id))
        self.assertEqual(response.status_code, 404)


if __name__ == "__main__":
    unittest.main()
