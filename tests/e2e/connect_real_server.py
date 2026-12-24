"""The real app for tests/e2e/test_connect_real.py and the others with a real computer: routes, line and Firestore
emulator are the shipped ones. Only Firebase's accounts and the mail server are
not there. Never imported by production; the E2E profile rejects live projects.
"""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import threading
import time
from types import SimpleNamespace

from app.core.e2e_profile import assert_safe_e2e_environment, e2e_test_mode_enabled

assert_safe_e2e_environment()
assert e2e_test_mode_enabled()

from firebase_admin import auth

UID = "connect-real"
EMAIL = f"{UID}@example.invalid"


def identity(token, **_kwargs):
    if token != f"token-{UID}":
        raise ValueError("Unknown test identity")
    return {"uid": UID, "sub": UID, "email": EMAIL, "email_verified": True, "auth_time": int(datetime.now(timezone.utc).timestamp())}


def account(uid, **_kwargs):
    assert uid == UID
    return SimpleNamespace(uid=uid, email=EMAIL, email_verified=True, disabled=False, custom_claims={}, tokens_valid_after_timestamp=0, provider_data=[], user_metadata=SimpleNamespace(creation_timestamp=0))


auth.verify_id_token = identity
auth.get_user = account

from app.core.security import AI_CONSENT_VERSION, db_firestore
from app.services import connect_review, mailer
from main import app  # noqa: F401 - uvicorn serves it

mailer.is_configured = lambda: False
db_firestore.collection("users").document(UID).set({"tier": "pro", "email": EMAIL, "ai_consent": {
    "version": AI_CONSENT_VERSION, "at": datetime.now(timezone.utc)}})

if os.environ.get("CONSENS_TEST_SCRIPT"):
    # consens' reviewers say what the script of tests/connect/scripted.mjs has for
    # them (`consens`: one list of marks per reviewer, null for one that fails)
    # and wait for the same file "review". Everything around their words is shipped.
    folder, reading, read = Path(os.environ["CONSENS_TEST_SCRIPT"]), threading.local(), connect_review.ConnectReviews._read

    def scripted_read(self, review, provider, *more):
        reading.review, reading.place = review, list(review.models).index(provider)
        return read(self, review, provider, *more)

    def scripted_marks(given):
        while not (folder / "review").exists():
            reading.review.cancellation.raise_if_cancelled()
            time.sleep(0.05)
        says = json.loads((folder / "script.json").read_text(encoding="utf-8"))["says"]
        marks = next(item for item in says if item["ask"] in given["question"])["consens"][reading.place]
        if marks is None:
            raise RuntimeError("This reviewer gave up")
        return json.dumps({"marks": marks})

    connect_review.ConnectReviews._read, connect_review.mock_review_text = scripted_read, scripted_marks
