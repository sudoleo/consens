"""Who may use the own plans, and how a computer gets and loses its token."""
import hashlib
import mimetypes
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core import security, static_delivery
from app.core.rate_limit import limiter
from app.services import connect_access, connect_devices, connect_state, mailer, persistence_guard
from app.services.agent_memory import looks_like_secret
from app.services.connect_devices import ConnectDeviceError, FirestoreConnectDevices, InvalidToken
from app.services.telegram_notifier import _scrub_alert_text
from test_chat_history import FakeChatDatabase

UID, OTHER = "plan-owner", "someone-else"
NOW = datetime(2026, 12, 22, 12, tzinfo=timezone.utc)
MACHINE = {"name": "MacBook", "platform": "mac", "arch": "arm64", "version": "1.0.0"}


@pytest.fixture
def db():
    return FakeChatDatabase()


@pytest.fixture
def repo(db):
    return FirestoreConnectDevices(db)


def connect(repo, uid=UID, *, now=NOW, **machine):
    _, code = repo.create_pairing(uid, now=now)
    return repo.pair(code, **{**MACHINE, **machine}, now=now)


def code_of(call, *args, **kwargs):
    with pytest.raises(ConnectDeviceError) as refused:
        call(*args, **kwargs)
    return refused.value.code


# --- the switches -------------------------------------------------------------


BOTH = ("claude", "chatgpt")


@pytest.mark.parametrize(("main", "claude", "chatgpt", "admin", "tester", "user"), [
    (None, None, None, BOTH, (), ()),
    ("all", None, "all", BOTH, ("chatgpt",), ("chatgpt",)),
    ("admin", "all", "all", BOTH, (), ()),
    ("off", "all", "all", (), (), ()),
    ("all", "off", "all", ("chatgpt",), ("chatgpt",), ("chatgpt",)),
    ("all", "everyone", " ALL ", ("chatgpt",), ("chatgpt",), ("chatgpt",)),
    ("yes", "all", "all", (), (), ()),
    ("testers", "all", "all", BOTH, BOTH, ()),
    ("all", "testers", "all", BOTH, BOTH, ("chatgpt",)),
    ("testers", "admin", " Testers ", BOTH, ("chatgpt",), ()),
    ("testers", None, "off", ("claude",), (), ()),
    ("admin", "testers", "testers", BOTH, (), ()),
    ("off", "testers", "testers", (), (), ()),
    ("tester", "testers", "testers", (), (), ()),
])
def test_the_narrower_switch_counts_and_a_misspelt_one_opens_nothing(monkeypatch, main, claude, chatgpt, admin, tester, user):
    monkeypatch.delenv("CONNECT_GEMINI", raising=False)
    for name, value in (("CONNECT_ACCESS", main), ("CONNECT_CLAUDE", claude), ("CONNECT_CHATGPT", chatgpt)):
        monkeypatch.delenv(name, raising=False) if value is None else monkeypatch.setenv(name, value)
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: uid == "admin")
    monkeypatch.setattr(connect_access, "is_connect_tester", lambda uid: uid == "tester")
    assert connect_access.open_providers("admin") == admin
    assert connect_access.open_providers("admin", is_admin=True) == admin
    assert connect_access.open_providers("tester") == connect_access.open_providers("tester", is_admin=False) == tester
    assert connect_access.open_providers(UID) == user and connect_access.enabled(UID) is bool(user)
    assert connect_access.open_providers("") == ()
    # Public pages speak of a plan only where nobody at all is left out.
    assert connect_access.open_to_everyone("chatgpt") is ("chatgpt" in user)


def test_gemini_waits_for_its_switch_and_no_other_plan_waits_with_it(monkeypatch):
    def unavailable(uid):
        raise security.TierStatusUnavailable("down")
    for name in ("CONNECT_ACCESS", "CONNECT_CLAUDE", "CONNECT_CHATGPT"):
        monkeypatch.setenv(name, "all")
    monkeypatch.delenv("CONNECT_GEMINI", raising=False)
    monkeypatch.setattr(connect_access, "is_user_admin", unavailable)
    assert connect_access.open_providers(UID) == BOTH and not connect_access.reads_account()
    monkeypatch.setenv("CONNECT_GEMINI", "admin")
    assert connect_access.reads_account()
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: uid == "admin")
    assert connect_access.open_providers("admin") == ("claude", "chatgpt", "gemini")
    assert connect_access.open_providers(UID) == BOTH
    # No public page has a sentence about it, so its switch cannot open it to everyone.
    monkeypatch.setattr(connect_access, "is_connect_tester", lambda uid: uid == "tester")
    monkeypatch.setenv("CONNECT_GEMINI", "all")
    assert connect_access.open_providers(UID) == BOTH and connect_access.open_providers("tester") == ("claude", "chatgpt", "gemini")
    assert not connect_access.open_to_everyone("gemini") and connect_access.public_plans() == "both"


@pytest.mark.parametrize("tier", ["free", "plus", "pro"])
def test_the_test_group_needs_no_plan_of_consens_and_costs_no_read_of_its_own(monkeypatch, tier):
    db, reads = FakeChatDatabase(), []
    db.collection("users").document(UID).set({"tier": tier, "connect_tester": True})
    # Only the exact value opens it.
    db.collection("users").document(OTHER).set({"tier": tier, "connect_tester": "yes"})
    collection = db.collection
    monkeypatch.setattr(security, "db_firestore", SimpleNamespace(collection=lambda name: reads.append(name) or collection(name)))
    for name in ("CONNECT_ACCESS", "CONNECT_CLAUDE", "CONNECT_CHATGPT"):
        monkeypatch.setenv(name, "testers")
    for uid in (UID, OTHER):
        security.invalidate_tier_cache(uid)
    assert security.get_user_tier(UID) == tier and connect_access.open_providers(UID) == BOTH
    assert connect_access.open_providers(UID) == BOTH and reads == ["users"]
    assert connect_access.open_providers(OTHER) == ()
    for uid in (UID, OTHER):
        security.invalidate_tier_cache(uid)


def test_an_unreadable_role_is_no_refusal_and_no_access(monkeypatch):
    def unavailable(uid):
        raise security.TierStatusUnavailable("down")
    monkeypatch.setattr(connect_access, "is_user_admin", unavailable)
    with pytest.raises(security.TierStatusUnavailable):
        connect_access.open_providers(UID)
    # A plan that is open to everybody needs no role.
    everybody = tuple(name for name, plan in connect_access.PLANS.items() if plan.most == "all")
    for name in ("CONNECT_ACCESS", *(connect_access.PLANS[plan].switch for plan in everybody)):
        monkeypatch.setenv(name, "all")
    assert connect_access.open_providers(UID) == everybody == ("claude", "chatgpt")


# --- pairing ------------------------------------------------------------------


def test_a_code_becomes_one_token_and_only_hashes_are_stored(db, repo):
    pairing, code = repo.create_pairing(UID, now=NOW)
    assert len(code) == 11 and code[5] == "-" and not set(code) & set("01ILOU")
    assert repo.pairing_status(UID, pairing["pairing_id"], now=NOW) == {"status": "waiting"}
    assert repo.inspect(code.lower().replace("-", " "), now=NOW) == UID
    uid, device, token = repo.pair(code, **MACHINE, now=NOW)
    assert uid == UID and connect_devices.TOKEN_RE.fullmatch(token)
    assert token not in repr(db.documents) and code.replace("-", "") not in repr(db.documents)
    assert repo.pairing_status(UID, pairing["pairing_id"], now=NOW) == {"status": "connected", "device_id": device["id"]}
    assert repo.authenticate(token).device_id == device["id"]
    assert repo.list(UID) == [device] and repo.owns(UID, device["id"])
    # Used up: the second computer with it learns no more than one with a wrong code.
    assert code_of(repo.pair, code, **MACHINE, now=NOW) == code_of(repo.inspect, "ZZZZZ-ZZZZZ", now=NOW) == "invalid_code"
    assert looks_like_secret(f"my token is {token}") and token not in _scrub_alert_text(token, limit=500)


def test_a_code_ends_after_ten_minutes_and_a_closed_account_gives_none_away(repo):
    pairing, code = repo.create_pairing(UID, now=NOW)
    assert code_of(repo.pair, code, **MACHINE, now=NOW, allowed=lambda uid: False) == "invalid_code"
    late = NOW + timedelta(minutes=10)
    assert code_of(repo.inspect, code, now=late) == code_of(repo.pair, code, **MACHINE, now=late) == "invalid_code"
    assert repo.pairing_status(UID, pairing["pairing_id"], now=late) == {"status": "expired"}
    # Somebody else's pairing looks like none.
    assert repo.pairing_status(OTHER, pairing["pairing_id"], now=NOW) == {"status": "expired"}
    for wrong in ("", None, "abc", "0OIL1-UUUUU", 5):
        assert code_of(repo.inspect, wrong) == "invalid_code"


def test_a_code_nobody_waits_for_leaves_no_name_behind(db, repo):
    browser = {"spki": "A" * 122 + "==", "name": "Annas iPhone"}

    def made(now=NOW):
        return repo.create_pairing(UID, browser=browser, now=now)[0]["pairing_id"]

    def kept():
        return "Annas iPhone" in repr(db.documents)

    pairing = made()
    repo.cancel_pairing(OTHER, pairing, now=NOW)
    assert kept(), "only its own account ends it"
    repo.cancel_pairing(UID, pairing, now=NOW)
    repo.cancel_pairing(UID, pairing, now=NOW)
    assert not kept() and repo.pairing_status(UID, pairing, now=NOW) == {"status": "expired"}
    late = NOW + timedelta(minutes=10)
    # Its page asks once more, the account makes the next one, or nobody comes back at all.
    pairing = made()
    assert repo.pairing_status(UID, pairing, now=late) == {"status": "expired"} and not kept()
    made()
    repo.create_pairing(UID, now=late)
    assert not kept()
    made()
    assert connect_devices.cleanup_expired_pairings(db, now=NOW) == 0 and kept()
    assert connect_devices.cleanup_expired_pairings(db, now=late) == 1 and not kept()
    # A code that was used stays as the answer to its page.
    pairing, code = repo.create_pairing(UID, now=late)
    _, device, _ = repo.pair(code, **MACHINE, now=late)
    repo.cancel_pairing(UID, pairing["pairing_id"], now=late)
    assert repo.pairing_status(UID, pairing["pairing_id"], now=late)["device_id"] == device["id"]


@pytest.mark.parametrize("by_computer", [False, True])
def test_ending_a_connection_ends_only_its_pairing(repo, by_computer):
    first, code = repo.create_pairing(UID, now=NOW)
    _, old, token = repo.pair(code, **MACHINE, now=NOW)
    second, code = repo.create_pairing(UID, now=NOW)
    if by_computer:
        repo.leave(connect_devices.hash_token(token), now=NOW)
    else:
        repo.remove(UID, old["id"], now=NOW)
    assert repo.pairing_status(UID, first["pairing_id"], now=NOW) == {"status": "expired"}
    assert repo.pairing_status(UID, second["pairing_id"], now=NOW) == {"status": "waiting"}
    _, new, _ = repo.pair(code, **MACHINE, now=NOW)
    assert repo.pairing_status(UID, second["pairing_id"], now=NOW) == {"status": "connected", "device_id": new["id"]}
    assert repo.pairing_status(UID, first["pairing_id"], now=NOW) == {"status": "expired"}
    assert repo.list(UID) == [new]


def test_a_code_made_for_one_program_works_for_no_other(db, repo):
    verifier = "v" * 43
    pairing, code = repo.create_pairing(UID, challenge=hashlib.sha256(verifier.encode()).hexdigest(), now=NOW)
    for other in (None, "", "w" * 43, hashlib.sha256(verifier.encode()).hexdigest()):
        assert code_of(repo.inspect, code, verifier=other, now=NOW) == "invalid_code"
        assert code_of(repo.pair, code, **MACHINE, verifier=other, now=NOW) == "invalid_code"
    # Refused, not used up: whoever only saw the code cannot take it from the one it was made for.
    assert repo.inspect(code, verifier=verifier, now=NOW) == UID
    repo.pair(code, **MACHINE, verifier=verifier, now=NOW)
    assert code_of(repo.pair, code, **MACHINE, verifier=verifier, now=NOW) == "invalid_code"
    # The line for the terminal is typed by a person and bound to nothing; a program may prove itself all the same.
    _, typed = repo.create_pairing(UID, now=NOW)
    assert repo.inspect(typed, now=NOW) == repo.inspect(typed, verifier=verifier, now=NOW) == UID


def test_open_codes_and_computers_are_capped(db, repo):
    codes = [repo.create_pairing(UID, now=NOW + timedelta(seconds=index))[1] for index in range(5)]
    assert len([path for path, data in db.documents.items() if path[0] == connect_devices.PAIRINGS_COLLECTION and "pairing_id" in data]) == 3
    assert code_of(repo.inspect, codes[0], now=NOW) == "invalid_code" and repo.inspect(codes[-1], now=NOW) == UID
    for index in range(connect_devices.MAX_DEVICES - 1):
        connect(repo, now=NOW, name=f"Computer {index}")
    later = NOW + timedelta(minutes=1)
    last = [repo.create_pairing(UID, now=later)[1] for _ in range(2)]
    repo.pair(last[0], **MACHINE, now=NOW)
    assert code_of(repo.pair, last[1], **MACHINE, now=NOW) == "too_many_computers"
    assert code_of(repo.create_pairing, UID, now=NOW) == "too_many_computers"
    assert len(repo.list(UID)) == connect_devices.MAX_DEVICES


def test_removing_deletes_and_only_the_owner_can(db, repo):
    _, device, token = connect(repo)
    assert code_of(repo.remove, OTHER, device["id"]) == code_of(repo.rename, OTHER, device["id"], "x") == "not_found"
    repo.rename(UID, device["id"], "  Work\n laptop ")
    assert repo.list(UID)[0]["name"] == "Work laptop"
    assert code_of(repo.rename, UID, device["id"], " \n ") == "invalid_name"
    repo.remove(UID, device["id"])
    with pytest.raises(InvalidToken):
        repo.authenticate(token)
    assert repo.list(UID) == [] and code_of(repo.remove, UID, device["id"]) == "not_found"
    # Its last message must not bring it back.
    with pytest.raises(Exception):
        repo.seen(connect_devices.hash_token(token), providers={})
    assert not [path for path in db.documents if path[0] == connect_devices.DEVICES_COLLECTION]


def test_a_deleted_account_keeps_nothing_and_gets_nothing_new(db, repo):
    connect(repo)
    _, code = repo.create_pairing(UID, now=NOW)
    connect(repo, OTHER)
    persistence_guard.deletion_ref(db, UID).set({"uid": UID, "status": "pending"})
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repo.create_pairing(UID)
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repo.pair(code, **MACHINE, now=NOW)
    connect_devices.delete_for_account(db, UID)
    left = [data for path, data in db.documents.items() if path[0].startswith("connect_")]
    assert left and all(data["uid"] == OTHER for data in left)


@pytest.mark.parametrize("language", ["en", "de"])
@pytest.mark.parametrize("plans, named", [("both", {"Claude", "ChatGPT"}), ("claude", {"Claude"}), ("chatgpt", {"ChatGPT"})])
def test_the_mail_about_a_new_computer_speaks_the_readers_language(language, plans, named):
    mail = mailer.build_new_computer_message(recipient="a@example.com", computer="<b>Mac</b>", plans=plans,
                                             app_url="https://example.com/app", language=language)
    assert ("Computer wurde mit deinem Konto verbunden" in mail["Subject"]) is (language == "de")
    page = mail.get_body(("html",)).get_content()
    assert "&lt;b&gt;Mac&lt;/b&gt;" in page and "https://example.com/app" in page
    assert {name for name in ("Claude", "ChatGPT") if name in page} == named


def test_the_mail_about_a_new_computer_goes_out_even_without_the_role(monkeypatch):
    from types import SimpleNamespace
    from app.api.routers import connect as router
    from app.core.security import TierStatusUnavailable

    def unreadable(uid):
        raise TierStatusUnavailable()

    sent = []
    monkeypatch.setattr(router.connect_access, "open_providers", unreadable)
    monkeypatch.setattr(router.auth, "get_user", lambda uid: SimpleNamespace(email="a@example.com"))
    monkeypatch.setattr(router.account_language, "of", lambda uid, db: "de")
    monkeypatch.setattr(router.mailer, "is_configured", lambda: True)
    monkeypatch.setattr(router.mailer, "deliver_now", sent.append)
    router._mail_new_computer(UID, "Mac")
    assert len(sent) == 1


def test_the_install_scripts_are_text_and_never_kept():
    # PowerShell reads a type it does not know in a legacy charset.
    assert [mimetypes.guess_type(f"install.{kind}")[0] for kind in ("sh", "ps1")] == ["text/plain", "text/plain"]
    assert static_delivery.static_cache_control("/static/connect/install.sh") == "no-cache"


def test_the_account_status_names_only_open_plans(monkeypatch):
    from app.api.routers import users
    monkeypatch.setenv("CONNECT_ACCESS", "all")
    monkeypatch.setenv("CONNECT_CHATGPT", "all")
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: False)
    monkeypatch.setattr(users, "verify_user_token", lambda token: UID)
    monkeypatch.setattr(users, "get_user_tier", lambda uid: "free")
    monkeypatch.setattr(users, "is_user_admin", lambda uid: False)
    monkeypatch.setattr(users, "_token_budget", lambda uid, tier: {})
    monkeypatch.setattr(users.security, "has_audio_consent", lambda uid: False)
    monkeypatch.setattr(users.account_language, "record", lambda *args, **kwargs: None)
    limiter.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(users.router)
    client = TestClient(app)
    ask = lambda: client.get("/user_status", headers={"Authorization": "Bearer x"}).json()["connect"]  # noqa: E731
    assert ask() == {"chatgpt": True}
    monkeypatch.setenv("CONNECT_ACCESS", "off")
    assert ask() == {}


def test_reading_an_account_ahead_never_forgets_a_deletion_that_just_began(monkeypatch):
    from app.core import security
    db = FakeChatDatabase()
    monkeypatch.setattr(security, "db_firestore", db)
    security.invalidate_auth_tombstone_cache("ahead", blocked=True)
    security.refresh_account_status("ahead")
    assert security._is_account_tombstoned("ahead") is True
    security.invalidate_auth_tombstone_cache("ahead")
    security.refresh_account_status("ahead")
    db.read_log.clear()
    assert security._is_account_tombstoned("ahead") is False and not db.read_log
    db.collection(security.ACCOUNT_DELETION_JOBS_COLLECTION).document("ahead").set({"status": "pending"})
    security.refresh_account_status("ahead")
    assert security._is_account_tombstoned("ahead") is True
    security.invalidate_auth_tombstone_cache("ahead")


def test_a_computer_in_use_costs_few_reads_an_hour():
    """Three clocks run on every open line, whatever it does. Each user has
    them all day, so what they read decides how many users a day's reads carry."""
    from app.api.routers import connect
    from app.core import security
    hour = 3600
    reads = (hour / connect.AHEAD_SECONDS + hour / security.TIER_CACHE_TTL_SECONDS + 3 * hour / connect.RECHECK_SECONDS)
    assert reads < 40
    # No request may find the account's status gone, nor a line whose check is too old to speak for it.
    assert connect.AHEAD_SECONDS + connect.ACCESS_SECONDS < security.AUTH_TOMBSTONE_CACHE_TTL_SECONDS
    assert connect.RECHECK_SECONDS + connect.ACCESS_SECONDS < connect.CHECKED_SECONDS


# --- what a computer says -------------------------------------------------------


def test_only_a_scoped_subscription_tag_identifies_a_plan_across_computers():
    def said(tag):
        return connect_state.providers_of({"claude": {"state": "ready", "subscription": tag}})

    one = said("a" * 24)
    assert one["claude"]["subscription"] == "a" * 24
    assert not connect_state.same_states(one, said("b" * 24))
    for value in ("alice@example.org", "a" * 16, "a" * 25, None, []):
        assert "subscription" not in said(value)["claude"]


@pytest.mark.parametrize("detail", ["verification_required", "verification_pending", "verification_expired",
                                    "verification_closed", "account_unnamed"])
def test_only_gemini_sign_in_may_report_a_verification_step(detail):
    row = {"state": "signed_out", "detail": detail, "url": "https://accounts.google.com/"}
    said = connect_state.providers_of({"gemini": row, "claude": row})
    assert said["gemini"]["detail"] == detail and "url" not in said["gemini"]
    assert said["claude"]["detail"] == ""
    assert connect_state.providers_of({"gemini": {**row, "state": "ready"}})["gemini"]["detail"] == ""


def test_what_a_computer_says_is_cut_to_its_form():
    said = connect_state.providers_of({
        "claude": {"state": "ready", "detail": "Provider says: <b>hi</b>", "account": "someone@example.com", "plan": "max",
                   "models": [{"id": "opus", "label": "Opus\x00 5.6 " + "x" * 200, "efforts": ["low", "LOW DOWN", 3], "default": 1},
                              {"id": "opus"}, {"id": "<script>"}, "x", *({"id": f"m{i}"} for i in range(80))],
                   "usage": [{"window": "five_hour", "used": 7, "resets_at": "2026-12-22T18:00:00+01:00"},
                             {"window": "seven_day", "used": float("nan")}, {"window": "year", "used": 0}], "usage_at": "2026-12-22T10:00:00.123Z", "secret": "x"},
        "chatgpt": {"state": ["ready"], "detail": "limit_reached", "account": "s…e@e…e.com", "usage": 3, "usage_at": "soon"},
        "another": {"state": "ready"}})
    claude, chatgpt = said["claude"], said["chatgpt"]
    assert set(said) == {"claude", "chatgpt"} and "secret" not in claude
    assert claude["detail"] == "" and claude["account"] == "" and claude["plan"] == "max"
    assert claude["models"][0]["efforts"] == ["low"] and claude["models"][0]["default"] is False
    assert len(claude["models"]) == 30 and len(claude["models"][0]["label"]) <= 80
    assert claude["usage"] == [{"window": "five_hour", "used": 1.0, "resets_at": "2026-12-22T17:00:00+00:00"}]
    huge = connect_state.providers_of({"claude": {"usage": [{"window": "five_hour", "used": 10 ** 400}, {"window": "seven_day", "used": -(10 ** 400)}]}})
    assert [row["used"] for row in huge["claude"]["usage"]] == [1.0, 0.0]
    assert chatgpt == {"state": "error", "detail": "limit_reached", "account": "s…e@e…e.com", "plan": "", "models": [], "usage": [],
                       "usage_at": ""}
    assert claude["usage_at"] == "2026-12-22T10:00:00.123000+00:00"
    assert connect_state.providers_of([1]) == {}
    assert connect_state.outdated("0.9.9") and connect_state.outdated(None) and not connect_state.outdated("1.0.0")


@pytest.fixture
def setup_mail(monkeypatch):
    """The route with an account of its own; nothing leaves this process."""
    from types import SimpleNamespace
    from app.api.routers import connect as router
    from app.core.rate_limit import ApiUidRateLimiter
    for name in ("CONNECT_ACCESS", "CONNECT_CHATGPT"):
        monkeypatch.setenv(name, "all")
    monkeypatch.setenv("CONNECT_CLAUDE", "off")
    monkeypatch.setattr(connect_access, "is_user_admin", lambda uid: False)
    monkeypatch.setattr(router, "verify_user_token", lambda token: UID)
    monkeypatch.setattr(router.auth, "get_user", lambda uid: SimpleNamespace(email=f"{uid}@example.com"))
    monkeypatch.setattr(router.account_language, "of", lambda uid, db: "de")
    monkeypatch.setattr(router, "api_uid_limiter", ApiUidRateLimiter())
    monkeypatch.setattr(router.mailer, "is_configured", lambda: True)
    sent = []
    monkeypatch.setattr(router.mailer, "deliver_now", lambda message: sent.append(message) or True)
    limiter.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(router.router)
    client = TestClient(app)
    ask = lambda **kwargs: client.post("/agent/connect/setup-mail", headers={"Authorization": "Bearer x"}, **kwargs)  # noqa: E731
    return SimpleNamespace(ask=ask, sent=sent, router=router, client=client)


def test_the_setup_link_goes_to_the_accounts_own_address_alone(setup_mail):
    answer = setup_mail.ask(json={"email": "stranger@example.com", "to": "stranger@example.com"})
    assert answer.status_code == 200 and "example.com" not in answer.text
    [mail] = setup_mail.sent
    assert mail["To"] == f"{UID}@example.com" and mail["Subject"] == "Dein Link für den Computer"
    plain = mail.get_body(("plain",)).get_content()
    # The address alone: no code, no token, nothing that signs anybody in.
    assert [word for word in plain.split() if word.startswith("http")] == [f"{setup_mail.router.SITE_URL}/app?lang=de#connect"]
    assert "ChatGPT-Abo" in plain and "Claude" not in str(mail)


def test_the_setup_link_names_both_plans_when_both_are_open(setup_mail, monkeypatch):
    monkeypatch.setenv("CONNECT_CLAUDE", "all")
    assert setup_mail.ask().status_code == 200
    assert "Claude- oder ChatGPT-Abo" in setup_mail.sent[0].get_body(("plain",)).get_content()


def test_the_setup_link_is_sent_a_few_times_and_no_more(setup_mail):
    assert [setup_mail.ask().status_code for _ in range(4)] == [200, 200, 200, 429]
    assert len(setup_mail.sent) == 3


def test_the_setup_link_needs_the_account_and_an_open_plan(setup_mail, monkeypatch):
    assert setup_mail.client.post("/agent/connect/setup-mail").status_code == 401
    monkeypatch.setenv("CONNECT_ACCESS", "off")
    assert setup_mail.ask().status_code == 403
    assert not setup_mail.sent


def test_a_setup_link_that_was_not_sent_is_no_success(setup_mail, monkeypatch):
    monkeypatch.setattr(setup_mail.router.mailer, "deliver_now", lambda message: False)
    assert setup_mail.ask().status_code == 502
    monkeypatch.setattr(setup_mail.router.mailer, "is_configured", lambda: False)
    assert setup_mail.ask().status_code == 503


def test_provider_setup_paths_and_reset_times_are_bounded_and_scoped():
    def state(name="claude", **fields):
        return connect_state.providers_of({name: fields})[name]

    for plan, path in [("claude", "/Users/Büro O'Neil/claude"), ("gemini", r"C:\Program Files\Büro\agy.exe")]:
        assert state(plan, state="signed_out", path=path)["path"] == path
    for bad in ["claude", "/tmp/bad\nline", "/tmp/bad\x7f", "/tmp/\u202eexe", "/" + "a" * 2048, None]:
        assert "path" not in state(state="ready", path=bad)
    assert "path" not in state("chatgpt", state="ready", path="/private/claude")
    assert "path" not in state(state="absent", path="/private/claude")
    at = 1800000000000
    assert state(state="limited", resets_at=at)["resets_at"] == at
    assert "resets_at" not in state(state="ready", resets_at=at)
    for bad in [True, -1, 1800000000, 10**80, "now"]:
        assert "resets_at" not in state(state="limited", resets_at=bad)
    assert state("chatgpt", state="installing", download_mb=150)["download_mb"] == 150
    assert "download_mb" not in state("chatgpt", state="ready", download_mb=150)
    assert state(state="signed_out", detail="claude_free")["detail"] == "claude_free"
    assert not state("chatgpt", state="signed_out", detail="claude_free")["detail"]
    assert state("gemini", state="ready", detail="models_empty")["detail"] == "models_empty"


@pytest.mark.parametrize("old_first", [False, True])
def test_an_old_code_or_a_late_cancellation_never_changes_the_new_computer(repo, old_first):
    before, old = repo.create_pairing(UID, now=NOW)
    after, new = repo.create_pairing(UID, now=NOW)
    if old_first:
        _, _, prior = repo.pair(old, now=NOW, **MACHINE)
    _, current, token = repo.pair(new, now=NOW, **MACHINE)
    if old_first:
        repo.leave(connect_devices.hash_token(prior), now=NOW)
    else:
        assert code_of(repo.pair, old, now=NOW, guided=True, **MACHINE) == "replaced_code"
    repo.cancel_pairing(UID, before["pairing_id"], now=NOW)
    assert repo.list(UID) == [current]
    assert repo.authenticate(token).device_id == current["id"]
    assert repo.pairing_status(UID, after["pairing_id"], now=NOW)["device_id"] == current["id"]


def test_a_pending_computer_lives_through_reading_but_not_a_crash(repo):
    pair, code = repo.create_pairing(UID, now=NOW)
    _, device, token = repo.pair(code, now=NOW, guided=True, awaiting="access", **MACHINE)
    key = connect_devices.hash_token(token)
    with pytest.raises(InvalidToken):
        repo.authenticate(token)
    assert repo.list(UID, now=NOW + timedelta(seconds=40))[0]["awaiting"] == "access"
    assert repo.progress(key, "access", now=NOW + timedelta(seconds=40))
    assert repo.list(UID, now=NOW + timedelta(seconds=90))[0]["id"] == device["id"]
    late = NOW + timedelta(minutes=3)
    assert repo.list(UID, now=late) == []
    assert not repo.progress(key, None, now=late)
    assert repo.pairing_status(UID, pair["pairing_id"], now=late) == {"status": "expired"}
    assert len([connect(repo, now=late) for _ in range(5)]) == 5


def test_a_guided_pairing_distinguishes_expired_used_and_displaced_codes(repo):
    codes = [repo.create_pairing(UID, now=NOW)[1] for _ in range(4)]
    assert code_of(repo.pair, codes[0], now=NOW, guided=True, **MACHINE) == "replaced_code"
    assert code_of(repo.pair, codes[1], now=NOW + timedelta(minutes=10), guided=True, **MACHINE) == "expired_code"
    repo.pair(codes[-1], now=NOW, **MACHINE)
    assert code_of(repo.pair, codes[-1], now=NOW, guided=True, **MACHINE) == "used_code"
    assert code_of(repo.inspect, codes[-1], now=NOW) == "invalid_code"


def test_maintenance_reclaims_only_abandoned_registrations(db, repo):
    _, old_code = repo.create_pairing(UID, now=NOW)
    _, old, _ = repo.pair(old_code, now=NOW, guided=True, awaiting="access", **MACHINE)
    _, code = repo.create_pairing(UID, now=NOW)
    _, current, token = repo.pair(code, now=NOW, guided=True, awaiting="access", **MACHINE)
    assert repo.progress(connect_devices.hash_token(token), None, now=NOW)
    connect_devices.cleanup_expired_pairings(db, now=NOW + timedelta(minutes=3))
    assert not repo.owns(UID, old["id"])
    assert repo.owns(UID, current["id"])
    assert repo.authenticate(token).device_id == current["id"]
