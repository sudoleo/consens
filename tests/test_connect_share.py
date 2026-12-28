"""A public page from a chat on the user's own computer (docs/connect.md
"Teilen"): the browser hands in its words, so every field is checked here, and
from then on it is a share like every other."""
import re
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from test_agent_share import share_app  # noqa: F401 - pytest finds the fixture here
from app.api.routers import connect as router_module, connect_share as plan_share_router, share as share_router
from app.core.rate_limit import api_uid_limiter
from app.services import connect_access, connect_share, persistence_guard, share_snapshots, watch_followers
from app.services.connect_devices import FirestoreConnectDevices

UID, OTHER = "uid-1", "uid-2"
QUESTION = "How do I back up a Postgres database?"
ANSWER = "Use `pg_dump`. It is **safe** while the database runs. [S1]"
SOURCES = [{"id": "S1", "title": "PostgreSQL docs", "url": "https://www.postgresql.org/docs/current/backup.html"}]


@pytest.fixture
def doubles():
    # Its own, undone before share_app's: the shared one may outlive those and
    # would then put them back.
    with pytest.MonkeyPatch.context() as patch:
        yield patch


@pytest.fixture
def plan(share_app, doubles):  # noqa: F811
    client, database, _ = share_app
    api_uid_limiter.reset()
    devices = FirestoreConnectDevices(database)
    for name, value in {"devices": devices, "db_firestore": database, "get_user_tier": lambda uid: "free",
                        "verify_user_token": lambda token: token if token in {UID, OTHER} else 1 / 0,
                        "account_status": SimpleNamespace(ensure_active=lambda uid: None)}.items():
        doubles.setattr(router_module, name, value)
    doubles.setattr(connect_access, "is_user_admin", lambda uid: False)
    doubles.setattr(connect_access, "is_connect_tester", lambda uid: False)
    # The account of the publishing request is the one of its token here, too.
    doubles.setattr(share_router, "verify_user_token", lambda token: token)
    doubles.setattr(share_router, "is_user_admin", lambda uid: False)
    for name in ("CONNECT_ACCESS", "CONNECT_CLAUDE", "CONNECT_CHATGPT"):
        doubles.setenv(name, "all")
    client.app.include_router(plan_share_router.router)

    def pair(uid):
        _, code = devices.create_pairing(uid)
        devices.pair(code, name="Wohnzimmer-Mac", platform="mac", arch="arm64", version="1.0.0")

    def prepare(who=UID, **fields):
        return client.post("/agent/connect/share-result", headers={"Authorization": f"Bearer {who}"},
                           json={"question": QUESTION, "answer": ANSWER, "sources": SOURCES, "plan": "claude",
                                 "label": "Claude Opus 5.6", **fields})

    def publish(who=UID, **fields):
        prepared = prepare(who, **fields)
        assert prepared.status_code == 200, prepared.text
        shared = client.post("/api/share", json={"id_token": who, "result_id": prepared.json()["result_id"]})
        assert shared.status_code == 200, shared.text
        return shared.json()

    def page(**fields):
        response = client.get(publish(**fields)["url"].split("consens.io")[-1])
        assert response.status_code == 200
        return response.text

    pair(UID)
    return SimpleNamespace(client=client, database=database, pair=pair, prepare=prepare, publish=publish, page=page,
                           shares=lambda: {path[-1]: data for path, data in database.documents.items() if path[0] == "shares" and len(path) == 2})


def answer_of(page):
    return re.search(r'<div class="share-md"[^>]*>(.*?)</div>\s*</section>', page, re.S)[1]


def test_the_page_shows_what_was_confirmed_and_whose_answer_it_is(plan):
    page = plan.page()
    assert QUESTION in page and "<strong>safe</strong>" in page and "Claude Opus 5.6" in page
    assert "https://www.postgresql.org/docs/current/backup.html" in page
    assert "This answer was written on the computer of the person who shared it, not by consens.io." in page
    assert "Shared on consens.io." in page
    assert '"author"' not in page
    # Not to be found by search engines, like every new share.
    assert "noindex" in page
    # What consens knows of the computer is not on the page.
    assert "Wohnzimmer" not in page


def test_a_shared_consens_answer_does_not_carry_that_note(share_app):  # noqa: F811
    from test_agent_share import _saved_turn, _share
    client, database, store = share_app
    _, shared = _share(client, *_saved_turn(database, store))
    assert "written on the computer" not in client.get(shared["url"].split("consens.io")[-1]).text


@pytest.mark.parametrize("fields", [
    {"question": "q" * (connect_share.MAX_QUESTION_CHARS + 1)},
    {"answer": "a" * (connect_share.MAX_ANSWER_CHARS + 1)},
    {"question": ""}, {"answer": ""}, {"answer": 7}, {"answer": ["text"]},
    {"sources": SOURCES * (connect_share.MAX_SOURCES + 1)},
    {"sources": [{**SOURCES[0], "folder": "Steuer"}]},
    {"sources": [{"url": "https://example.com/" + "a" * 2000}]},
    {"plan": "another"}, {"label": "x" * 121}, {"pictures": 100}, {"pictures": -1}, {"pictures": True},
    # Nothing that says where the chat lives has a field to arrive in.
    {"chat_id": "a" * 32}, {"folder": "Steuer"}, {"device": "Wohnzimmer-Mac"}, {"agent_activity": []}, {"model_responses": {}},
    {"differences_data": {}}, {"is_public_indexed": True},
])
def test_other_and_oversized_fields_are_refused(plan, fields):
    assert plan.prepare(**fields).status_code == 422
    assert not [path for path in plan.database.documents if path[0] == "pending_results"]


@pytest.mark.parametrize("fields", [{"question": " \n "}, {"answer": "\u0000 \n"}])
def test_an_answer_of_nothing_is_not_shared(plan, fields):
    assert plan.prepare(**fields).status_code == 400


def test_the_words_cannot_bring_markup_pictures_or_scripts(plan):
    answer = answer_of(plan.page(answer="\n\n".join([
        "Hello <script>alert(1)</script> <img src=x onerror=alert(1)> <iframe src='https://evil.example'></iframe>",
        "![shot](https://tracker.example/pixel.png)", "![made](picture:p1)", "![local](file:///Users/anna/a.png)",
        "[click](javascript:alert(1))", "[data](data:text/html;base64,PHNjcmlwdD4=)",
    ])))
    for tag in ("<script", "<img", "<iframe"):
        assert tag not in answer
    for scheme in ("javascript:", "data:text", "file:"):
        assert f'href="{scheme}' not in answer


def test_links_to_a_computer_or_with_access_keep_only_their_words(plan):
    answer = answer_of(plan.page(sources=[], answer="\n\n".join([
        "[the preview](http://localhost:3000/a)", "[the router](http://192.168.1.1/)", "[the nas](https://nas.local/x)",
        "[the bucket](https://files.example.com/x?token=abc123)", "[**bold** login](https://me:pw@example.com/)",
        "<http://10.0.0.5/status>", "[the manual](https://www.postgresql.org/docs/)",
    ])))
    assert re.findall(r'href="([^"]+)"', answer) == ["https://www.postgresql.org/docs/"]
    for words in ("the preview", "the router", "the nas", "the bucket", "<strong>bold</strong> login", "the manual"):
        assert words in answer


def test_nothing_that_signs_somebody_in_is_published(plan):
    address = "https://app.example.com/cb#access_token=abc123"
    published = plan.publish(question=f"Is {address} right?", answer=f"[Sign in]({address}), {address}, [part 2](https://example.com/a#part-2) [S1]",
                             sources=[{"id": "S1", "title": f"At {address}", "url": address}])
    page = plan.client.get(published["url"].split("consens.io")[-1]).text
    assert "abc123" not in page + str(plan.database.documents) + published["url"]
    assert {"https://app.example.com/cb", "https://example.com/a#part-2"} <= set(re.findall(r'href="([^"]+)"', page))


def test_sources_that_are_not_public_are_left_out(plan):
    plan.publish(sources=[SOURCES[0], {"id": "S2", "title": "Notes", "url": "file:///Users/anna/notes.md"},
                          {"id": "S3", "title": "Preview", "url": "http://localhost:8080/"},
                          {"id": "S4", "title": "Private", "url": "https://example.com/a?access_token=1"}])
    [share] = plan.shares().values()
    assert [source["url"] for source in share["sources"]] == [SOURCES[0]["url"]]


def test_the_share_keeps_nothing_of_the_chat_or_the_computer(plan):
    plan.publish(pictures=2)
    [share] = plan.shares().values()
    assert share["answer_origin"] == "plan" and share["made_images"] == 2
    assert not {"chat_id", "turn_id", "device_id", "folder", "model_responses", "review_notes"} & {key for key, value in share.items() if value}
    assert "Wohnzimmer" not in str(share)
    assert "Pictures made with AI belong to this answer." in plan.page(pictures=2)


@pytest.mark.parametrize("said, kept", [
    (lambda now: now - timedelta(days=2), True), (lambda now: now + timedelta(days=2), False), (lambda now: now - timedelta(days=9000), False)])
def test_the_time_of_the_answer_is_believed_only_where_it_can_be_true(said, kept):
    now = datetime.now(timezone.utc)
    at = datetime.fromisoformat(connect_share.build(UID, question="q", answer="a", sources=[], answered_at=said(now).isoformat())["answered_at"])
    assert (abs(at - said(now)) < timedelta(seconds=5)) == kept
    assert at <= datetime.now(timezone.utc)
    assert connect_share.build(UID, question="q", answer="a", sources=[], answered_at="gestern")["answered_at"]


def test_the_same_answer_gets_the_same_link_and_another_account_its_own(plan):
    first = plan.publish()
    assert plan.publish()["share_id"] == first["share_id"]
    assert plan.publish(answer=ANSWER + " Done.")["share_id"] != first["share_id"]
    plan.pair(OTHER)
    assert plan.publish(OTHER)["share_id"] != first["share_id"]


def test_nobody_publishes_what_another_account_prepared(plan):
    prepared = plan.prepare().json()["result_id"]
    assert plan.client.post("/api/share", json={"id_token": OTHER, "result_id": prepared}).status_code in {403, 404}
    assert not plan.shares()


def test_it_is_managed_and_ended_like_every_share(plan, monkeypatch):
    # The double knows no query by position; nobody follows this page.
    monkeypatch.setattr(watch_followers, "delete_followers_for_share", lambda share_id, db=None: 0)
    shared = plan.publish()
    path = shared["url"].split("consens.io")[-1]
    listed = plan.client.request("GET", "/api/my/shares", headers={"Authorization": f"Bearer {UID}"})
    assert [item["question"] for item in listed.json()["shares"]] == [QUESTION]
    assert plan.client.request("DELETE", f"/api/share/{shared['share_id']}", json={"id_token": OTHER}).status_code in {403, 404}
    assert plan.client.get(path).status_code == 200
    assert plan.client.request("DELETE", f"/api/share/{shared['share_id']}", json={"id_token": UID}).status_code == 200
    share_snapshots.invalidate_share_cache()
    assert plan.client.get(path).status_code == 410


def test_only_an_account_with_a_computer_and_an_open_plan_shares(plan, monkeypatch):
    assert plan.client.post("/agent/connect/share-result", json={"question": "q", "answer": "a"}).status_code == 401
    assert plan.prepare(OTHER).status_code == 404
    for name in ("CONNECT_ACCESS", "CONNECT_CLAUDE", "CONNECT_CHATGPT"):
        monkeypatch.setenv(name, "admin")
    assert plan.prepare().status_code in {403, 404}


@pytest.mark.parametrize("error, status", [(persistence_guard.AccountDeletionInProgress("x"), 409), (RuntimeError("x"), 503)])
def test_a_refused_write_says_so(plan, monkeypatch, error, status):
    def refuse(*args, **kwargs):
        raise error
    monkeypatch.setattr(plan_share_router.share_snapshots, "save_pending_result", refuse)
    assert plan.prepare().status_code == status


def test_too_many_in_an_hour_have_to_wait(plan, monkeypatch):
    monkeypatch.setattr(plan_share_router.limiter, "enabled", False)
    assert [plan.prepare().status_code for _ in range(41)][-2:] == [200, 429]
