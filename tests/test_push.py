"""Notifications while consens.io is closed: what is encrypted for whom, who
is signed on, where it may go and what a run tells (services/push.py)."""
import base64
import json
import logging
import re
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient
from slowapi.errors import RateLimitExceeded

import main
from app.api.routers import push as router_module
from app.core import web_app
from app.core.rate_limit import api_uid_limiter, limiter
from app.core.security import CustomSecurityMiddleware
from app.core.site import SITE_URL
from app.core.static_delivery import StaticDeliveryMiddleware
from app.services import account_deletion, apns, live_activity, persistence_guard, push, web_push
from app.services.push_devices import MAX_DEVICES, FirestorePushDevices, device_id
from scripts.push_keys import key_pair
from test_chat_history import FakeChatDatabase

UID, OTHER = "push-owner", "someone-else"
CHAT = "chat_1"
ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc:123"
# RFC 8291, appendix A.
UA_PUBLIC = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
UA_AUTH = "BTBZMqHH6r4Tts7J_aSIgg"


def headers(who=UID):
    return {"Authorization": f"Bearer {who}"}


def browser(endpoint=ENDPOINT, **keys):
    return {"transport": "web", "endpoint": endpoint, "keys": {"p256dh": UA_PUBLIC, "auth": UA_AUTH, **keys}}


@pytest.fixture
def keys(monkeypatch):
    public, private = key_pair()
    monkeypatch.setenv("WEB_PUSH_PUBLIC_KEY", public)
    monkeypatch.setenv("WEB_PUSH_PRIVATE_KEY", private)
    return public


@pytest.fixture
def apple(monkeypatch):
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    for name, value in {"APNS_KEY_ID": "KEY1234567", "APNS_TEAM_ID": "TEAM123456", "APNS_PRIVATE_KEY": pem.replace("\n", "\\n")}.items():
        monkeypatch.setenv(name, value)
    apns._token.clear()
    return key.public_key()


@pytest.fixture
def db(monkeypatch):
    limiter.reset()
    api_uid_limiter.reset()
    push._none.clear()
    push._told.clear()
    for name in ("WEB_PUSH_PUBLIC_KEY", "WEB_PUSH_PRIVATE_KEY", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_PRIVATE_KEY", "APNS_TOPIC"):
        monkeypatch.delenv(name, raising=False)
    database = FakeChatDatabase()
    monkeypatch.setattr(push, "devices", FirestorePushDevices(database))
    monkeypatch.setattr(push, "RETRY_SECONDS", 0)
    # Sent at once, so that a test sees what became of it.
    monkeypatch.setattr(push, "_pool", SimpleNamespace(submit=lambda work, *args: work(*args)))
    return database


@pytest.fixture
def client(db, monkeypatch):
    monkeypatch.setattr(router_module, "verify_user_token", lambda token: token if token in {UID, OTHER} else 1 / 0)
    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, main.handle_rate_limit)
    app.add_middleware(CustomSecurityMiddleware)
    app.add_middleware(StaticDeliveryMiddleware)
    app.include_router(router_module.router)
    return TestClient(app)


class Service:
    """The push services: answers with ``status`` and keeps what came."""

    def __init__(self, monkeypatch, *statuses, body=None):
        self.requests, self.statuses, self.body = [], list(statuses), body
        made = httpx.Client(transport=httpx.MockTransport(self.answer))
        monkeypatch.setattr(web_push, "_client", lambda: made)
        monkeypatch.setattr(apns, "_client", lambda: made)

    def answer(self, request):
        self.requests.append(request)
        status = self.statuses.pop(0) if len(self.statuses) > 1 else (self.statuses or [201])[0]
        if status is None:
            raise httpx.ConnectError("down")
        return httpx.Response(status, json=self.body)


# --- the message itself ------------------------------------------------------------


def test_the_message_is_encrypted_as_in_the_rfcs_example():
    sender = ec.derive_private_key(int.from_bytes(web_push.unb64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), "big"), ec.SECP256R1())
    body = web_push.encrypt(b"When I grow up, I want to be a watermelon", UA_PUBLIC, UA_AUTH, padded=0,
                            salt=web_push.unb64("DGv6ra1nlYgDCS1FRnbzlw"), sender=sender)
    assert web_push.b64(body) == (
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A"
        "_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN")


def test_the_length_does_not_tell_what_happened():
    assert len({len(web_push.encrypt(text, UA_PUBLIC, UA_AUTH)) for text in (b"{}", b"x" * 200)}) == 1


def test_what_waits_for_a_click_is_done_everywhere_but_in_the_words(db, keys, monkeypatch):
    Service(monkeypatch, 201)
    plain, encrypt, heard = [], web_push.encrypt, []
    monkeypatch.setattr(web_push, "encrypt", lambda message, *args: plain.append(message) or encrypt(message, *args))
    monkeypatch.setattr(push.account_changes.changes, "news_changed", lambda *news: heard.append(news))
    browser = {"transport": "web", "endpoint": ENDPOINT, "p256dh": UA_PUBLIC, "auth": UA_AUTH}
    push.devices.put(UID, ENDPOINT, browser)
    assert push.tell(UID, CHAT, push.LEFT)
    assert json.loads(plain[0]) == {"kind": "done", "chat": CHAT, "left": True}
    assert heard == [(UID, CHAT, "done")]
    assert not push._wants({**browser, "questions_only": True}, push.LEFT)
    assert not push._wants({"transport": "apns"}, push.LEFT)
    # Of no chat nothing can wait.
    assert not push.tell(UID, "", push.LEFT)


def test_a_browser_gets_kind_and_chat_signed_by_us_and_nothing_else(db, keys, monkeypatch):
    service, plain = Service(monkeypatch, 201), []
    encrypt = web_push.encrypt
    monkeypatch.setattr(web_push, "encrypt", lambda message, *args: plain.append(message) or encrypt(message, *args))
    push.devices.put(UID, ENDPOINT, {"transport": "web", "endpoint": ENDPOINT, "p256dh": UA_PUBLIC, "auth": UA_AUTH})
    assert push.tell(UID, CHAT, push.DONE)
    [request] = service.requests
    assert json.loads(plain[0]) == {"kind": "done", "chat": CHAT}
    assert str(request.url) == ENDPOINT and request.headers["content-encoding"] == "aes128gcm"
    assert len(request.headers["topic"]) == 32 and int(request.headers["ttl"]) > 0
    token, key = re.fullmatch(r"vapid t=([^,]+), k=(.+)", request.headers["authorization"]).groups()
    public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), web_push.unb64(key))
    claims = jwt.decode(token, public, algorithms=["ES256"], audience="https://fcm.googleapis.com")
    assert key == keys and claims["sub"] == SITE_URL
    assert CHAT.encode() not in request.content


def test_helper_questions_have_independent_topics_and_no_question_text(monkeypatch):
    sent = []
    monkeypatch.setattr(web_push, "send", lambda device, message, **options: sent.append((json.loads(message), options["topic"])))
    for key in ("a" * 32, "b" * 32):
        push._send(push.WEB, "device", {"over": True}, CHAT, push.WAITING, UID, key)
    assert sent[0][1] != sent[1][1]
    assert sent[0][0] == {"kind": "waiting", "chat": CHAT, "question": "a" * 32}


def test_iphone_replaces_the_helper_question_with_a_failure_in_the_same_chat(monkeypatch):
    sent = []
    monkeypatch.setattr(apns, "send", lambda device, **options: sent.append(options))
    push._send(push.APNS, "device", {}, CHAT, push.WAITING, UID, "a" * 32)
    push._send(push.APNS, "device", {}, CHAT, push.FAILED, UID)
    assert sent[0]["topic"] == sent[1]["topic"]
    assert "question" not in sent[0]


def test_iphone_alerts_for_questions_and_failures_but_not_successful_answers(db, apple, monkeypatch):
    service = Service(monkeypatch, 200)
    phone = {"transport": "apns", "token": "ab" * 32, "environment": "development"}
    push.devices.put(UID, phone["token"], phone)
    push.tell(UID, CHAT, push.WAITING)
    push.tell(UID, CHAT, push.DONE)
    assert len(service.requests) == 1
    push.tell(UID, CHAT, push.FAILED)
    first, second = service.requests
    assert json.loads(second.content)["kind"] == "failed"
    assert str(first.url) == f"https://api.sandbox.push.apple.com/3/device/{phone['token']}"
    assert json.loads(first.content) == {
        "aps": {"alert": {"title": "consens.io", "loc-key": "push.waiting"}, "sound": "default", "thread-id": CHAT, "mutable-content": 1},
        "kind": "waiting", "chat": CHAT}
    assert (first.headers["apns-topic"], first.headers["apns-push-type"]) == ("io.consens.app", "alert")
    token = first.headers["authorization"].removeprefix("bearer ")
    assert jwt.get_unverified_header(token)["kid"] == "KEY1234567"
    assert jwt.decode(token, apple, algorithms=["ES256"])["iss"] == "TEAM123456"
    # Apple refuses a new token with every message.
    assert second.headers["authorization"] == first.headers["authorization"]
    assert len(first.headers["apns-collapse-id"]) <= 64


def test_apples_real_client_speaks_http2():
    client = apns._client.__wrapped__()
    assert client._transport._pool._http2 is True
    client.close()


# --- where a message may go -------------------------------------------------------------


@pytest.mark.parametrize("endpoint", [
    ENDPOINT, "https://updates.push.services.mozilla.com/wpush/v2/abc", "https://web.push.apple.com/QABC",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAD%2b"])
def test_the_known_services_are_taken(client, keys, endpoint):
    answer = client.put("/api/my/push/devices", json=browser(endpoint), headers=headers())
    assert (answer.status_code, answer.json()) == (200, {"id": device_id(endpoint)})


@pytest.mark.parametrize("endpoint", [
    "https://example.com/push", "http://fcm.googleapis.com/fcm/send/a", "https://fcm.googleapis.com.evil.example/x",
    "https://evilfcm.googleapis.com/x", "https://notify.windows.com.example/x", "https://fcm.googleapis.com@example.com/x",
    "https://fcm.googleapis.com:8443/x", "https://127.0.0.1/x", "https://example.com\\@fcm.googleapis.com/x",
    "https://example.com#.push.apple.com", "https://web.push.apple.com/x#y", "https://[::1", "file:///etc/passwd", "",
    ENDPOINT + "\n", ENDPOINT + "x" * 3000])
def test_no_other_address_is_ever_called(client, db, keys, monkeypatch, endpoint):
    assert client.put("/api/my/push/devices", json=browser(endpoint), headers=headers()).status_code == 422
    assert push.devices.list(UID) == {}
    # One that got into the database all the same.
    service = Service(monkeypatch)
    push.devices.put(UID, endpoint or "x", {"transport": "web", "endpoint": endpoint, "p256dh": UA_PUBLIC, "auth": UA_AUTH})
    push.tell(UID, CHAT, push.DONE)
    assert service.requests == []


def test_a_redirect_is_not_followed(db, keys, monkeypatch):
    seen = []

    def answer(request):
        seen.append(str(request.url))
        return httpx.Response(302, headers={"Location": "https://example.com/"})

    real = web_push._client.__wrapped__()
    real._transport = httpx.MockTransport(answer)
    monkeypatch.setattr(web_push, "_client", lambda: real)
    push.devices.put(UID, ENDPOINT, {"transport": "web", "endpoint": ENDPOINT, "p256dh": UA_PUBLIC, "auth": UA_AUTH})
    push.tell(UID, CHAT, push.DONE)
    assert seen == [ENDPOINT]


@pytest.mark.parametrize("wrong", [{"p256dh": "AAAA"}, {"auth": "AAAA"}, {"p256dh": "BC" + "A" * 85}, {"auth": "!!!"}])
def test_keys_that_encrypt_nothing_are_refused(client, keys, wrong):
    assert client.put("/api/my/push/devices", json=browser(**wrong), headers=headers()).status_code == 422


# --- who is signed on --------------------------------------------------------------------


def test_without_keys_there_is_nothing(client, db, monkeypatch):
    from app.core.assets import _push_key
    assert _push_key() == "" and not push.enabled() and not push.tell(UID, CHAT, push.DONE)
    assert client.put("/api/my/push/devices", json=browser(), headers=headers()).status_code == 404
    phone = {"transport": "apns", "token": "ab" * 32}
    assert client.put("/api/my/push/devices", json=phone, headers=headers()).status_code == 404
    # Halves of two pairs are no pair.
    monkeypatch.setenv("WEB_PUSH_PUBLIC_KEY", key_pair()[0])
    monkeypatch.setenv("WEB_PUSH_PRIVATE_KEY", key_pair()[1])
    assert web_push.public_key() == ""


def test_only_the_header_signs_a_device_on(client, keys):
    assert client.put("/api/my/push/devices", json=browser()).status_code == 401
    client.cookies.set("__session", UID)
    assert client.put("/api/my/push/devices", json=browser()).status_code == 401
    assert client.put("/api/my/push/devices", json=browser(), headers=headers("nobody")).status_code == 401
    assert client.delete(f"/api/my/push/devices/{'a' * 64}").status_code == 401


def test_a_device_belongs_to_whoever_signed_on_last(client, db, keys):
    key = client.put("/api/my/push/devices", json=browser(), headers=headers()).json()["id"]
    client.put("/api/my/push/devices", json=browser(), headers=headers(OTHER))
    assert push.devices.list(UID) == {} and list(push.devices.list(OTHER)) == [key]
    # The one before cannot sign it off any more.
    assert client.delete(f"/api/my/push/devices/{key}", headers=headers()).status_code == 204
    assert list(push.devices.list(OTHER)) == [key]
    assert client.delete(f"/api/my/push/devices/{key}", headers=headers(OTHER)).status_code == 204
    assert push.devices.list(OTHER) == {}
    assert client.delete(f"/api/my/push/devices/{key}", headers=headers(OTHER)).status_code == 204
    assert not [name for name in db.documents if "push_" in str(name)]


def test_signing_off_works_with_messages_switched_off(client, keys, monkeypatch):
    key = client.put("/api/my/push/devices", json=browser(), headers=headers()).json()["id"]
    monkeypatch.delenv("WEB_PUSH_PUBLIC_KEY")
    assert client.delete(f"/api/my/push/devices/{key}", headers=headers()).status_code == 204
    assert push.devices.list(UID) == {}


def test_the_oldest_device_makes_room(db):
    now = datetime(2026, 12, 23, tzinfo=timezone.utc)
    for index in range(MAX_DEVICES + 2):
        push.devices.put(UID, f"device-{index}", {"transport": "web"}, now=now + timedelta(minutes=index))
    # One that signs on again keeps its place and is the newest.
    push.devices.put(UID, "device-2", {"transport": "web"}, now=now + timedelta(hours=1))
    push.devices.put(UID, "device-new", {"transport": "web"}, now=now + timedelta(hours=2))
    left = push.devices.list(UID)
    assert len(left) == MAX_DEVICES
    assert device_id("device-2") in left and device_id("device-3") not in left and device_id("device-new") in left
    # Whose it was goes with it: the account's deletion looks only at what is left.
    assert len([name for name in db.documents if "push_owners" in str(name)]) == MAX_DEVICES


def test_a_deleted_account_leaves_no_device(db, keys):
    push.devices.put(UID, ENDPOINT, {"transport": "web"})
    push.devices.put(OTHER, "other", {"transport": "web"})
    account_deletion.FirestoreAccountDeletion(db)._delete_push_devices(UID)
    assert push.devices.list(UID) == {} and len(push.devices.list(OTHER)) == 1
    assert len([name for name in db.documents if "push_owners" in str(name)]) == 1
    # A tab still open must not sign on again while the deletion is under way.
    persistence_guard.deletion_ref(db, UID).set({"status": "pending"})
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        push.devices.put(UID, ENDPOINT, {"transport": "web"})
    assert push.devices.list(UID) == {}


# --- sending ------------------------------------------------------------------------------


def web_device(endpoint=ENDPOINT):
    return {"transport": "web", "endpoint": endpoint, "p256dh": UA_PUBLIC, "auth": UA_AUTH}


@pytest.mark.parametrize(("statuses", "requests", "kept"), [
    ((201,), 1, True), ((410,), 1, False), ((404,), 1, False), ((403,), 1, True), ((429,), 1, True),
    ((500, 201), 2, True), ((None, 410), 2, False), ((None,), 2, True)])
def test_a_dead_address_goes_and_a_failure_is_tried_once_more(db, keys, monkeypatch, caplog, statuses, requests, kept):
    # As in production (core/observability.py): httpx would print the address.
    monkeypatch.setattr(logging.getLogger("httpx"), "disabled", True)
    caplog.set_level(logging.INFO)
    service = Service(monkeypatch, *statuses)
    push.devices.put(UID, ENDPOINT, web_device())
    push.tell(UID, CHAT, push.DONE)
    assert len(service.requests) == requests and bool(push.devices.list(UID)) is kept
    # The address and the chat stand in no log.
    assert "Push transport=web kind=done" in caplog.text and "abc:123" not in caplog.text and CHAT not in caplog.text


@pytest.mark.parametrize(("status", "reason", "kept"), [
    (410, "Unregistered", False), (400, "BadDeviceToken", False), (403, "InvalidProviderToken", True), (400, "BadTopic", True)])
def test_a_phone_without_the_app_goes(db, apple, monkeypatch, status, reason, kept):
    Service(monkeypatch, status, body={"reason": reason})
    push.devices.put(UID, "ab" * 32, {"transport": "apns", "token": "ab" * 32, "environment": "production"})
    push.tell(UID, CHAT, push.FAILED)
    assert bool(push.devices.list(UID)) is kept


def test_late_gone_keeps_a_renewed_registration(db, keys, monkeypatch):
    first = datetime(2026, 1, 1, tzinfo=timezone.utc)
    key = push.devices.put(UID, ENDPOINT, web_device(), now=first)

    def gone(*args, **kwargs):
        push.devices.put(UID, ENDPOINT, web_device(), now=first + timedelta(seconds=1))
        return web_push.GONE

    monkeypatch.setattr(web_push, "send", gone)
    push.tell(UID, CHAT, push.DONE)
    assert key in push.devices.list(UID)


@pytest.mark.parametrize("kind", [push.DONE, push.FAILED])
def test_read_during_backoff_cancels_chat_retry(db, keys, monkeypatch, kind):
    service = Service(monkeypatch, None, 201)
    push.devices.put(UID, ENDPOINT, web_device())
    monkeypatch.setattr(push.time, "sleep", lambda _: push.over(UID, CHAT))
    push.tell(UID, CHAT, kind)
    assert len(service.requests) == 1


@pytest.mark.parametrize("gone", [lambda: push.devices.remove(UID, device_id(ENDPOINT)),
                                  lambda: push.devices.put(OTHER, ENDPOINT, web_device())])
def test_nobody_hears_of_it_after_signing_off_between_two_tries(db, keys, monkeypatch, gone):
    service = Service(monkeypatch, None, 201)
    push.devices.put(UID, ENDPOINT, web_device())
    monkeypatch.setattr(push.time, "sleep", lambda _: gone())
    push.tell(UID, CHAT, push.DONE)
    assert len(service.requests) == 1


@pytest.mark.parametrize("answered", [True, False])
def test_retry_only_while_the_same_helper_question_is_open(db, keys, monkeypatch, answered):
    service = Service(monkeypatch, None, 201)
    push.devices.put(UID, ENDPOINT, web_device())
    question = "a" * 32
    monkeypatch.setattr(push.time, "sleep", lambda _: push.over(UID, CHAT, question if answered else "b" * 32))
    push.tell(UID, CHAT, push.WAITING, question)
    assert len(service.requests) == (1 if answered else 2)


def test_questions_only_is_per_device_and_preserves_retractions(client, keys, apple, monkeypatch):
    phone = {"transport": "apns", "token": "ab" * 32}
    filtered = {**browser(), "over": True}
    other = browser(ENDPOINT + "-other")
    for device in [phone, filtered]:
        for choice, status in [("true", 422), (True, 200)]:
            response = client.put("/api/my/push/devices", json={**device, "questions_only": choice}, headers=headers())
            assert response.status_code == status
    client.put("/api/my/push/devices", json=other, headers=headers())
    sent = []
    monkeypatch.setattr(push, "_send", lambda transport, key, device, chat, kind, uid, question: sent.append((key, chat, kind, question)))
    monkeypatch.setattr(push, "SHORT_RUN_SECONDS", 0)
    run = push.RunNews(UID, CHAT)
    run.frame("hold", {"hold": {"id": "h1"}})
    run.frame("hold", {"hold": {"id": "h1", "revision": 2}})
    run.frame("hold", {"hold": None})
    run.frame("final", {})
    push.tell(UID, CHAT, push.FAILED)
    push.tell(UID, "", "missed")

    def events(address):
        return [(chat, kind) for key, chat, kind, question in sent if key == device_id(address) and not question]

    assert events(phone["token"]) == [(CHAT, "waiting"), ("", "missed")]
    assert events(ENDPOINT) == [(CHAT, "waiting"), (CHAT, "over"), ("", "missed")]
    assert events(other["endpoint"]) == [(CHAT, "waiting"), (CHAT, "done"), (CHAT, "failed"), ("", "missed")]
    first, second = "a" * 32, "b" * 32
    push.tell(UID, CHAT, push.WAITING, first)
    push.tell(UID, CHAT, push.WAITING, second)
    push.over(UID, CHAT, first)
    assert [(kind, question) for key, chat, kind, question in sent if key == device_id(ENDPOINT) and question] == [
        ("waiting", first), ("waiting", second), ("over", first),
    ]
    client.put("/api/my/push/devices", json=phone, headers=headers())
    push.tell(UID, CHAT, push.DONE)
    assert events(phone["token"])[-1] == ("", "missed")
    assert events(other["endpoint"])[-1] == (CHAT, "done")
    push.tell(UID, CHAT, push.FAILED)
    assert events(phone["token"])[-1] == (CHAT, "failed")


def test_a_filter_change_applies_to_a_pending_retry(db, keys, monkeypatch):
    service = Service(monkeypatch, 503, 201)
    push.devices.put(UID, ENDPOINT, web_device())
    monkeypatch.setattr(push.time, "sleep", lambda _: push.devices.put(UID, ENDPOINT, {**web_device(), "questions_only": True}))
    push.tell(UID, CHAT, push.DONE)
    assert len(service.requests) == 1


def test_only_a_browser_that_said_it_can_takes_a_notification_away(client, db, keys, monkeypatch):
    """Older ones would show it as news, and Safari shows every message."""
    service = Service(monkeypatch, 201)
    for name, over in {"new": True, "old": False}.items():
        client.put("/api/my/push/devices", json={**browser(f"{ENDPOINT}-{name}"), **({"over": True} if over else {})}, headers=headers())
    client.put("/api/my/push/devices", json={**browser("https://web.push.apple.com/c"), "over": True}, headers=headers())
    push.tell(UID, CHAT, push.DONE)
    assert len(service.requests) == 3
    push.over(UID, CHAT)
    assert [str(request.url) for request in service.requests[3:]] == [f"{ENDPOINT}-new"]
    # Still waiting at the push service, it is replaced there.
    assert service.requests[3].headers["topic"] in {request.headers["topic"] for request in service.requests[:3]}


def test_one_broken_device_does_not_cost_the_others_theirs(db, keys, monkeypatch):
    service = Service(monkeypatch, 201)
    push.devices.put(UID, "a", {**web_device(), "p256dh": "broken"})
    push.devices.put(UID, "b", {"transport": "pigeon"})
    push.devices.put(UID, "c", web_device("https://web.push.apple.com/c"))
    push.tell(UID, CHAT, push.DONE)
    assert [request.url.host for request in service.requests] == ["web.push.apple.com"]


def test_an_account_without_a_device_is_read_once(client, db, keys, monkeypatch):
    reads, listed = [], push.devices.list
    monkeypatch.setattr(push.devices, "list", lambda uid: reads.append(uid) or listed(uid))
    push.tell(UID, CHAT, push.DONE)
    assert not push.tell(UID, CHAT, push.DONE) and reads == [UID]
    # Nobody was told, so nothing is remembered to be taken back.
    assert push.account_changes.changes.news(UID) == {} and not push._told
    # A device that signs on is told of at once.
    service = Service(monkeypatch, 201)
    client.put("/api/my/push/devices", json=browser(), headers=headers())
    assert push.tell(UID, CHAT, push.DONE) and len(service.requests) == 1


def test_sending_holds_up_nobody_and_fails_silently(db, keys, monkeypatch):
    waiting = []
    monkeypatch.setattr(push, "_pool", SimpleNamespace(submit=lambda work, *args: waiting.append((work, args))))
    monkeypatch.setattr(push, "_room", push.threading.BoundedSemaphore(2))
    assert [push.tell(UID, CHAT, push.DONE) for _ in range(3)] == [True, True, False]
    monkeypatch.setattr(push.devices, "list", lambda uid: 1 / 0)
    for work, args in waiting:
        work(*args)
    assert push.tell(UID, CHAT, push.DONE)


@pytest.mark.parametrize(("chat", "kind"), [("", "done"), ("a b", "done"), ("a" * 201, "done"), (CHAT, "hello")])
def test_nothing_odd_goes_out(db, keys, chat, kind):
    assert not push.tell(UID, chat, kind)


# --- what a run tells ------------------------------------------------------------------------


@pytest.fixture
def told(monkeypatch):
    said = []
    monkeypatch.setattr(push, "tell", lambda uid, chat, kind: said.append((uid, chat, kind)))
    monkeypatch.setattr(push, "SHORT_RUN_SECONDS", 0)
    return said


def test_a_run_tells_each_question_and_its_end_once(told):
    news = push.RunNews(UID, CHAT)
    news.frame("accepted", {"turn_id": "t"})
    news.frame("hold", {"hold": {"id": "h1"}})
    # A second reviewer joined the open question; then it was decided.
    news.frame("hold", {"hold": {"id": "h1", "revision": 2}})
    news.frame("hold", {"hold": None, "id": "h1"})
    news.frame("hold", {"hold": {"id": "h2"}})
    news.frame("handover", {})
    news.frame("hold", {"hold": {"id": "h3"}})
    news.frame("final", {})
    assert [kind for _, _, kind in told] == ["waiting", "waiting", "done"]


@pytest.mark.parametrize(("code", "kinds"), [("cancelled", []), ("hold_timeout", ["failed"]), (None, ["failed"])])
def test_a_stop_is_no_news(told, code, kinds):
    push.RunNews(UID, CHAT).frame("error", {"error": "x", "code": code})
    assert [kind for _, _, kind in told] == kinds


def test_a_short_run_and_a_silent_one_tell_nothing(told, monkeypatch):
    silent = push.RunNews(UID, CHAT, silent=True)
    silent.frame("hold", {"hold": {"id": "h1"}})
    silent.frame("final", {})
    monkeypatch.setattr(push, "SHORT_RUN_SECONDS", 10)
    push.RunNews(UID, CHAT).frame("final", {})
    assert told == []


# --- the service worker -------------------------------------------------------------------------


def test_the_worker_is_served_for_push_alone(client):
    answer = client.get(web_app.PUSH_WORKER_PATH, headers={"Accept-Encoding": "identity"})
    assert answer.status_code == 200 and answer.headers["content-type"].startswith("text/javascript")
    # A browser must see a new version at once, and the worker loads nothing.
    assert answer.headers["cache-control"] == "no-cache"
    assert answer.headers["content-security-policy"] == "default-src 'none'"
    script = answer.text
    assert '"fetch"' not in script and "caches" not in script and "importScripts" not in script
    words = json.loads(re.search(r"const WORDS = (\{.*\});", script)[1])
    assert set(words) == {"en", "de"} and set(words["de"]) == push.KINDS | push.TASK_KINDS | {push.LEFT}
    assert all(words["de"][kind] != words["en"][kind] for kind in push.KINDS)
    # The same bytes for every reader, or each language would look like a new version.
    assert client.get(web_app.PUSH_WORKER_PATH, headers={"Accept-Language": "de"}).text == script


def test_the_app_serves_the_worker_and_its_page_names_the_key(keys):
    with_app = TestClient(main.app)
    assert with_app.get(web_app.PUSH_WORKER_PATH).status_code == 200
    page = with_app.get("/app").text
    assert f'data-push-key="{keys}"' in page


def test_the_keys_script_makes_a_pair_that_works(monkeypatch):
    public, private = key_pair()
    monkeypatch.setenv("WEB_PUSH_PUBLIC_KEY", public)
    monkeypatch.setenv("WEB_PUSH_PRIVATE_KEY", private)
    assert web_push.public_key() == public and len(base64.urlsafe_b64decode(private + "=")) == 32


def test_the_page_offers_the_iphone_app_its_switch_only_with_apples_key(apple, monkeypatch):
    page = lambda: TestClient(main.app).get("/app", headers={"host": "localhost"}).text
    assert re.search(r'id="runNotifySetting"[^>]* data-push-app', page())
    monkeypatch.delenv("APNS_KEY_ID")
    assert "data-push-app" not in page()


# --- the running answer on the Lock Screen (services/live_activity.py) -------------------------


DISPLAY = {"token": "CD" * 80, "environment": "development", "chat": CHAT}


@pytest.fixture
def shown(client, db, apple, monkeypatch):
    """A run of UID that is followed by one display, and what reaches it."""
    # These tests drive the single-run display. Its second, shared display
    # must not leave a worker running against another test's simulated clock.
    monkeypatch.setattr(live_activity.live_board, "_boards", {})
    monkeypatch.setattr(live_activity.live_board, "_start_thread", lambda: None)
    monkeypatch.setattr(live_activity, "_pool", SimpleNamespace(submit=lambda work, *args: work(*args)))
    monkeypatch.setattr(live_activity, "_runs", {})
    monkeypatch.setattr(live_activity, "RETRY_SECONDS", 0)
    service = Service(monkeypatch, 200)
    news = push.RunNews(UID, CHAT)
    news.frame("accepted", {"turn_id": "t"})
    assert client.put("/api/my/push/live", json=DISPLAY, headers=headers()).status_code == 204
    return news, service


def said(service):
    found = [json.loads(request.content)["aps"] for request in service.requests]
    return [(aps["event"], aps["content-state"]["state"]) for aps in found]


def test_a_display_hears_at_once_then_of_each_change_and_of_the_end(shown):
    news, service = shown
    news.frame("delta", {"text": "a"})
    news.frame("hold", {"hold": {"id": "h1"}})
    news.frame("hold", {"hold": {"id": "h1", "revision": 2}})
    news.frame("hold", {"hold": None, "id": "h1"})
    news.frame("handover", {})
    news.frame("final", {})
    news.close()
    assert said(service) == [("update", "working"), ("update", "waiting"), ("update", "working"), ("end", "working")]
    first, last = service.requests[0], service.requests[-1]
    assert str(first.url) == "https://api.sandbox.push.apple.com/3/device/" + "cd" * 80
    assert first.headers["apns-topic"] == "io.consens.app.push-type.liveactivity"
    assert (first.headers["apns-push-type"], first.headers["apns-priority"]) == ("liveactivity", "10")
    now = json.loads(first.content)["aps"]
    assert now["stale-date"] - now["timestamp"] == live_activity.STALE_SECONDS
    # Gone at once, not for the four hours iOS would keep it.
    end = json.loads(last.content)["aps"]
    assert end["dismissal-date"] == end["timestamp"]
    assert all(CHAT not in request.content.decode() for request in service.requests)


@pytest.mark.parametrize("over", [
    lambda news: news.frame("error", {"error": "x", "code": "cancelled"}), lambda news: news.frame("error", {"error": "x"}),
    lambda news: news.close()])
def test_every_end_of_a_run_takes_the_display_away(shown, client, over):
    news, service = shown
    over(news)
    assert said(service)[-1][0] == "end"
    assert live_activity._runs == {}
    assert client.put("/api/my/push/live", json=DISPLAY, headers=headers()).status_code == 409


def test_a_long_run_repeats_itself_before_the_display_grows_old(shown, monkeypatch):
    news, service = shown
    assert live_activity.REPEAT_SECONDS < live_activity.STALE_SECONDS
    news.live.said_at -= live_activity.REPEAT_SECONDS
    news.frame("delta", {"text": "a"})
    news.frame("delta", {"text": "b"})
    assert said(service) == [("update", "working")] * 2
    assert service.requests[-1].headers["apns-priority"] == "5"


def test_a_run_that_waits_in_silence_keeps_its_display(shown):
    news, service = shown
    news.frame("hold", {"hold": {"id": "h1"}})
    live_activity._repeat()
    news.live.said_at -= live_activity.REPEAT_SECONDS
    live_activity._repeat()
    live_activity._repeat()
    assert said(service) == [("update", "working")] + [("update", "waiting")] * 2
    assert live_activity.LOOK_SECONDS + live_activity.REPEAT_SECONDS < live_activity.STALE_SECONDS


def test_only_a_run_of_this_account_can_be_followed(shown, client):
    news, service = shown
    assert client.put("/api/my/push/live", json=DISPLAY, headers=headers(OTHER)).status_code == 409
    assert client.put("/api/my/push/live", json={**DISPLAY, "chat": "other"}, headers=headers()).status_code == 409
    assert client.put("/api/my/push/live", json=DISPLAY).status_code == 401
    assert client.put("/api/my/push/live", json={**DISPLAY, "token": "zz"}, headers=headers()).status_code == 422
    assert len(service.requests) == 1


def test_a_silent_run_and_a_repeated_request_have_no_display(shown):
    news, _ = shown
    push.RunNews(UID, CHAT).close()
    push.RunNews(UID, "watch", silent=True).frame("accepted", {})
    assert list(live_activity._runs.values()) == [news.live]


def test_the_next_run_of_a_chat_is_not_ended_by_the_one_before(shown):
    news, service = shown
    news.frame("handover", {})
    after = push.RunNews(UID, CHAT)
    after.frame("accepted", {})
    news.close()
    assert live_activity._runs[(UID, CHAT)] is after.live


def test_a_display_that_is_gone_is_told_nothing_more(shown, monkeypatch):
    news, service = shown
    service.statuses, service.body = [410], {"reason": "Unregistered"}
    news.frame("hold", {"hold": {"id": "h1"}})
    news.frame("handover", {})
    assert len(service.requests) == 2


def test_without_apples_key_nothing_is_followed(shown, client, monkeypatch):
    monkeypatch.delenv("APNS_KEY_ID")
    assert client.put("/api/my/push/live", json=DISPLAY, headers=headers()).status_code == 404


def test_a_task_without_a_chat_is_told_in_words_every_device_has(db, keys, apple, monkeypatch):
    sent = []
    monkeypatch.setattr(web_push, "send", lambda device, message, **how: sent.append(json.loads(message)) or web_push.SENT)
    monkeypatch.setattr(apns, "_post", lambda device, message, headers, **how: sent.append(message) or web_push.SENT)
    monkeypatch.setattr(push.account_language, "of", lambda uid, db: "de")
    monkeypatch.setattr(push.devices, "list", lambda uid: {"a": {"transport": "web"}, "b": {"transport": "apns"}})
    assert push.tell(UID, "", "off")
    assert sent[0] == {"kind": "failed", "chat": "", "task": "off"}
    assert sent[1]["aps"]["alert"] == {"title": "consens.io", "body": "Eine geplante Aufgabe wurde abgeschaltet."}
    assert push.tell(UID, "", "model_unavailable")
    assert sent[2] == {"kind": "failed", "chat": "", "task": "missed", "reason": "model_unavailable"}
    assert sent[3]["kind"] == "missed"
    assert "Wähle unter „Geplant“ ein anderes Modell." in sent[3]["aps"]["alert"]["body"]
    assert push.tell(UID, "", "signed_out")
    assert sent[4]["task"] == "missed" and sent[4]["reason"] == "signed_out"
    assert "am Computer bei Claude" in sent[5]["aps"]["alert"]["body"]
    for chat, kind in ((CHAT, "off"), ("", "done"), ("", "nothing")):
        assert not push.tell(UID, chat, kind)


def test_snoozed_chat_only_silences_ordinary_completion(told):
    data = {"bookmark_meta": {"snooze_until": 4102444800000}}
    push.RunNews(UID, CHAT).frame("handover", data)
    push.RunNews(UID, CHAT).frame("final", data)
    push.RunNews(UID, CHAT).frame("error", data)
    push.RunNews(UID, CHAT).frame("hold", {"hold": {"id": "h"}, **data})
    assert [kind for _, _, kind in told] == ["failed", "waiting"]
