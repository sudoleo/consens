"""The real app for tests/e2e/test_connect_real.py: routes, line and Firestore
emulator are the shipped ones. Only Firebase's accounts and the mail server are
not there. Never imported by production; the E2E profile rejects live projects.
"""
from datetime import datetime, timezone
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
from app.services import mailer
from main import app  # noqa: F401 - uvicorn serves it

mailer.is_configured = lambda: False
db_firestore.collection("users").document(UID).set({"tier": "pro", "email": EMAIL, "ai_consent": {
    "version": AI_CONSENT_VERSION, "at": datetime.now(timezone.utc)}})
