"""Authenticated dictation, real consent checks and transactional counters."""
import base64
import io
import wave

import httpx
import pytest

from adapter_test_support import http_adapter, login  # noqa: F401
from app.services import dictation

pytestmark = pytest.mark.real_ai_consent
PATH = "/api/my/dictation"
CONSENT = PATH + "-consent"
PCM = b"\x00\x20" * 16001
BODY = {"pcm16": base64.b64encode(PCM).decode()}
OWNER = login("owner")


def allow(h, allowed=True):
    return h.client.put(CONSENT, headers=OWNER, json={"version": "openai-v1", "allowed": allowed})


@pytest.fixture
def h(http_adapter, monkeypatch):
    h = http_adapter
    monkeypatch.setenv("DICTATION_ENABLED", "1")
    monkeypatch.setenv("OPENROUTER_API_KEY", "local-test")
    h.calls = []

    def provider(url, **kwargs):
        h.calls.append((url, kwargs))
        return httpx.Response(200, json={"text": "  Guten Tag!  "}, request=httpx.Request("POST", url))

    monkeypatch.setattr(dictation._client(), "post", provider)
    return h


def agree(h):
    assert h.client.post("/api/my/ai-consent", headers=OWNER).status_code == 200
    assert allow(h).status_code == 200


def test_separate_opt_in_and_revocation_even_when_disabled(h, monkeypatch):
    assert h.client.post(PATH, json=BODY).status_code == 401
    assert allow(h).status_code == 403
    assert h.client.post(PATH, json=BODY, headers=OWNER).json()["code"] == "ai_consent_required"
    assert h.client.post("/api/my/ai-consent", headers=OWNER).status_code == 200
    assert h.client.post(PATH, json=BODY, headers=OWNER).json()["code"] == "audio_consent_required"
    assert h.client.put(CONSENT, headers=OWNER, json={"version": "old", "allowed": True}).status_code == 409
    assert allow(h).status_code == 200
    monkeypatch.delenv("DICTATION_ENABLED")
    assert h.client.post(PATH, json=BODY, headers=OWNER).status_code == 503
    assert allow(h, False).status_code == 200
    monkeypatch.setenv("DICTATION_ENABLED", "1")
    assert h.client.post(PATH, json=BODY, headers=OWNER).status_code == 403
    assert not h.calls


def test_exact_wav_no_context_no_audio_persistence(h):
    agree(h)
    response = h.client.post(PATH, json=BODY, headers=OWNER)
    assert response.status_code == 200, response.text
    assert response.json() == {"text": "Guten Tag!"}
    assert "no-store" in response.headers["cache-control"]
    (url, call), = h.calls
    assert url.endswith("/audio/transcriptions")
    payload = call["json"]
    assert set(payload) == {"model", "keyterms", "input_audio", "provider"}
    assert payload["keyterms"] == dictation.KEYTERMS
    assert payload["model"] == "openai/gpt-transcribe"
    assert payload["provider"] == {"data_collection": "deny"}
    with wave.open(io.BytesIO(base64.b64decode(payload["input_audio"]["data"]))) as audio:
        assert audio.getparams()[:4] == (1, 2, 16000, 16001)
        assert audio.readframes(16001) == PCM
    assert "Guten Tag" not in repr(h.db.documents)
    assert BODY["pcm16"] not in repr(h.db.documents)
    assert h.db.documents[("users", "owner", "chat_state", "dictation")]["seconds"] == 2


def test_german_page_gives_a_short_language_hint_only(h):
    agree(h)
    result = h.client.post(PATH, json=BODY, headers={**OWNER, "Accept-Language": "de-CH, de;q=0.8"})
    assert result.status_code == 200
    _, call = h.calls[0]
    assert call["json"]["language"] == "de" and "GitHub Pull Request" in call["json"]["keyterms"]
    assert "de-CH" not in repr(call)


@pytest.mark.parametrize("limit", ["GLOBAL_SECONDS", "ACCOUNT_SECONDS"])
def test_reservations_before_provider_even_on_timeout(h, monkeypatch, limit):
    agree(h)
    monkeypatch.setattr(dictation, limit, 3)

    def timeout(*args, **kwargs):
        h.calls.append(1)
        raise httpx.ReadTimeout("private text")

    monkeypatch.setattr(dictation._client(), "post", timeout)
    result = h.client.post(PATH, json=BODY, headers=OWNER)
    assert result.status_code == 502 and "private text" not in result.text
    result = h.client.post(PATH, json=BODY, headers=OWNER)
    assert result.status_code == 429 and result.json()["code"] == "dictation_limit"
    assert len(h.calls) == 1


def test_batched_quota_checks_still_block_deletion_and_incomplete_reads(h, monkeypatch):
    from test_chat_history import FakeTransaction

    agree(h)
    original = FakeTransaction.get_all
    reads = []
    deletion = dictation.persistence_guard.deletion_ref(h.db, "owner")

    def batch(tx, refs):
        reads.append([ref.path for ref in refs])
        snapshots = original(tx, refs)
        if len(reads) == 1:
            return [doc for doc in snapshots if doc.reference.path != deletion.path]
        return snapshots

    monkeypatch.setattr(FakeTransaction, "get_all", batch)
    assert h.client.post(PATH, json=BODY, headers=OWNER).status_code == 503
    h.db.documents[deletion.path] = {"status": "pending"}
    with pytest.raises(dictation.persistence_guard.AccountDeletionInProgress):
        dictation.reserve(h.db, "owner", 1)
    assert len(reads) == 2 and len(set(reads[0])) == 4 and reads[0] == reads[1]
    assert not h.calls and ("global_usage", "dictation") not in h.db.documents


def test_invalid_audio_and_context_cannot_reach_provider(h):
    agree(h)
    for payload in [{"pcm16": "bad!"}, {"pcm16": "YQ=="}, {**BODY, "chat": "private"},
                    {"pcm16": base64.b64encode(PCM + b"x").decode()}]:
        assert h.client.post(PATH, json=payload, headers=OWNER).status_code == 422
    assert h.client.post(PATH, json={"pcm16": "A" * 3_842_000}, headers=OWNER).status_code == 413
    assert not h.calls
    assert h.client.post(PATH, json={"pcm16": "A" * 3_840_000}, headers=OWNER).status_code == 200
