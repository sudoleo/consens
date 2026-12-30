"""Ending Apple's tokens with an account (app/services/apple_sign_in.py)."""

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from app.services import apple_sign_in

KEY = ec.generate_private_key(ec.SECP256R1())
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                        serialization.NoEncryption()).decode()


@pytest.fixture
def apple(monkeypatch):
    """Configured, with Apple's answers in `answers` and what it was asked in `asked`."""
    for name, value in {"KEY_ID": "KEY1234567", "TEAM_ID": "TEAM123456", "PRIVATE_KEY": PEM,
                        "SERVICE_ID": "io.consens.web"}.items():
        monkeypatch.setenv(f"APPLE_SIGN_IN_{name}", value)
    for name in ("APNS_TOPIC", "APNS_TEAM_ID"):
        monkeypatch.delenv(name, raising=False)

    class Apple:
        answers, asked = [], []

    def post(url, *, data, **_):
        Apple.asked.append((url, data))
        answer = Apple.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    Apple.answers, Apple.asked = [], []
    monkeypatch.setattr(apple_sign_in.httpx, "post", post)
    return Apple


def test_the_button_shows_only_where_the_tokens_can_be_ended_again(apple, monkeypatch):
    assert apple_sign_in.offered() == {"app": True, "web": True}
    monkeypatch.setenv("APPLE_SIGN_IN_PRIVATE_KEY", PEM.replace("\n", "\\n"))
    assert apple_sign_in.offered() == {"app": True, "web": True}
    monkeypatch.delenv("APPLE_SIGN_IN_SERVICE_ID")
    assert apple_sign_in.offered() == {"app": True, "web": False}
    monkeypatch.setenv("APPLE_SIGN_IN_PRIVATE_KEY", "not a key")
    assert apple_sign_in.offered() == {"app": False, "web": False}


def test_the_team_can_come_from_the_push_settings(apple, monkeypatch):
    monkeypatch.delenv("APPLE_SIGN_IN_TEAM_ID")
    assert apple_sign_in.offered()["app"] is False
    monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
    assert apple_sign_in.offered()["app"] is True


def test_the_apps_code_becomes_the_token_that_is_ended(apple):
    apple.answers = [httpx.Response(200, json={"refresh_token": "lasting"}), httpx.Response(200)]
    kept = apple_sign_in.grant({"code": "one-time"})
    apple_sign_in.revoke(kept)
    (token_url, traded), (revoke_url, ended) = apple.asked
    assert token_url == "https://appleid.apple.com/auth/token"
    assert (traded["code"], traded["grant_type"], traded["client_id"]) == ("one-time", "authorization_code", "io.consens.app")
    assert revoke_url == "https://appleid.apple.com/auth/revoke"
    assert (ended["token"], ended["token_type_hint"], ended["client_id"]) == ("lasting", "refresh_token", "io.consens.app")
    claims = jwt.decode(ended["client_secret"], KEY.public_key(), algorithms=["ES256"],
                        audience="https://appleid.apple.com")
    assert (claims["iss"], claims["sub"]) == ("TEAM123456", "io.consens.app")
    assert jwt.get_unverified_header(ended["client_secret"])["kid"] == "KEY1234567"


def test_a_browsers_token_is_ended_for_the_services_id(apple):
    apple.answers = [httpx.Response(200)]
    apple_sign_in.revoke(apple_sign_in.grant({"access_token": "short"}))
    [(_, ended)] = apple.asked
    assert (ended["token"], ended["token_type_hint"], ended["client_id"]) == ("short", "access_token", "io.consens.web")


@pytest.mark.parametrize("proof", [None, "code", {}, {"code": 7}, {"code": "x" * 5000}, {"access_token": " "}])
def test_what_is_no_proof_asks_apple_nothing(apple, proof):
    assert apple_sign_in.grant(proof) is None
    assert apple.asked == []


@pytest.mark.parametrize("answer", [
    httpx.Response(400, json={"error": "invalid_grant"}), httpx.Response(200, json={}), httpx.Response(200, json=[]),
    httpx.Response(200, text="<html>"), httpx.Response(503), httpx.ConnectError("down"),
])
def test_a_code_apple_does_not_take_never_stops_the_deletion(apple, answer, caplog):
    apple.answers = [answer]
    assert apple_sign_in.grant({"code": "one-time-secret"}) is None
    assert "one-time-secret" not in caplog.text


def test_only_an_unreachable_apple_is_worth_another_try(apple):
    kept = {"token": "t", "hint": "refresh_token", "client": "app"}
    for answer in (httpx.ConnectError("down"), httpx.Response(503), httpx.Response(429)):
        apple.answers = [answer]
        with pytest.raises(apple_sign_in.AppleUnavailable):
            apple_sign_in.revoke(kept)
    apple.answers = [httpx.Response(400, json={"error": "invalid_request"})]
    apple_sign_in.revoke(kept)
    apple_sign_in.revoke(None)
    assert len(apple.asked) == 4
