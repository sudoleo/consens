"""One bounded mono recording, independent of the chat and its model selection."""

import base64
import binascii
import io
import math
import os
import wave
from datetime import datetime, timezone

import httpx

from app.core.openrouter_contract import OPENROUTER_BASE_URL, OPENROUTER_REFERER, OPENROUTER_TITLE
from app.core.security import audio_allowed
from app.services import persistence_guard
from app.services.llm.credentials import openrouter_api_key, resolve_developer_api_keys

MODEL = "openai/gpt-transcribe"
# Static vocabulary only. A draft, a previous turn or memory would expose
# content the person never chose to include in the recording.
KEYTERMS = ["consens.io", "OpenAI", "Claude", "Gemini", "ChatGPT", "OpenRouter", "GitHub", "Pull Request", "TypeScript"]
SAMPLE_RATE = 16_000
BYTES_PER_SECOND = 2 * SAMPLE_RATE
MAX_SECONDS = 90
ACCOUNT_SECONDS = 30 * 60
GLOBAL_SECONDS = 100 * 60 * 60


class ConsentRequired(Exception):
    pass


class DailyLimit(Exception):
    pass


class TranscriptionFailed(Exception):
    pass


def configured_key() -> str | None:
    if os.getenv("DICTATION_ENABLED") == "1":
        return openrouter_api_key(resolve_developer_api_keys())
    return None


def decode(encoded: str) -> bytes:
    # Headerless signed PCM16 LE has exactly one duration. Neither client
    # timestamps nor container metadata decide how much gets reserved.
    try:
        pcm = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError("Invalid audio") from None
    if len(pcm) % 2 or not BYTES_PER_SECOND // 4 <= len(pcm) <= MAX_SECONDS * BYTES_PER_SECOND:
        raise ValueError("Invalid duration")
    return pcm


def reserve(db, uid: str, seconds: int) -> None:
    """Reserve before sending. A timeout can still be a billable call."""
    now = datetime.now(timezone.utc)
    day = now.date().isoformat()
    user = db.collection("users").document(uid)
    account = user.collection("chat_state").document("dictation")
    total = db.collection("global_usage").document("dictation")

    def operation(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx, now=now)
        if not audio_allowed(user.get(transaction=tx).to_dict() or {}):
            raise ConsentRequired
        updates = []
        for ref, limit in ((account, ACCOUNT_SECONDS), (total, GLOBAL_SECONDS)):
            record = ref.get(transaction=tx).to_dict() or {}
            used = int(record["seconds"]) if record.get("day") == day else 0
            if used + seconds > limit:
                raise DailyLimit
            updates.append((ref, {"day": day, "seconds": used + seconds}))
        for ref, values in updates:
            tx.set(ref, values)

    persistence_guard._run_transaction(db, operation)


def transcribe(db, uid: str, key: str, pcm: bytes) -> str:
    reserve(db, uid, math.ceil(len(pcm) / BYTES_PER_SECOND))
    audio = io.BytesIO()
    with wave.open(audio, "wb") as wav:
        wav.setparams((1, 2, SAMPLE_RATE, 0, "NONE", ""))
        wav.writeframes(pcm)
    try:
        response = httpx.post(
            f"{OPENROUTER_BASE_URL}/audio/transcriptions",
            headers={"Authorization": f"Bearer {key}", "HTTP-Referer": OPENROUTER_REFERER,
                     "X-Title": OPENROUTER_TITLE},
            json={
                "model": MODEL,
                "keyterms": KEYTERMS,
                "input_audio": {"format": "wav", "data": base64.b64encode(audio.getvalue()).decode("ascii")},
                "provider": {"data_collection": "deny"},
            },
            timeout=httpx.Timeout(30, connect=5),
        )
        response.raise_for_status()
        result = response.json()
    except (httpx.HTTPError, ValueError):
        raise TranscriptionFailed from None
    text = result.get("text") if isinstance(result, dict) else None
    if not isinstance(text, str) or len(text) > 10_000:
        raise TranscriptionFailed
    return text.strip()
