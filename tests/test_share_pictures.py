"""Pictures chosen for one public link are separate from the answer and every other link."""

import base64
from io import BytesIO

import pytest
from PIL import Image

from app.services import connect_share, share_snapshots as snapshots
from test_agent_share import UID, _agent_turn, share_app  # noqa: F401 (fixture)

PREFIX = "data:image/jpeg;base64,"


def _url(raw):
    return PREFIX + base64.b64encode(raw).decode("ascii")


def _photo(color="red", *, size=(20, 10), fmt="JPEG"):
    exif = Image.Exif()
    exif[270] = "private filename"
    stream = BytesIO()
    Image.new("RGB", size, color).save(stream, fmt, exif=exif)
    return stream.getvalue()


def _pending(db, *, plan=False):
    if plan:
        data = connect_share.build(UID, question="How?", answer="Here.", sources=[], plan="chatgpt")
        key = connect_share.result_id(data)
    else:
        data = snapshots.build_agent_pending_result(UID, _agent_turn())
        key = snapshots.agent_pending_result_id(UID, "c" * 32, "2" * 32)
    return snapshots.save_pending_result(data, db=db, result_id=key)


def _post(client, key, pictures):
    return client.post("/api/share", json={"id_token": "token", "result_id": key, "pictures": pictures})


@pytest.mark.parametrize("plan", [False, True])
def test_only_the_shared_page_gets_fresh_pixels_and_no_originals(share_app, plan, monkeypatch):
    client, db, _ = share_app
    key = _pending(db, plan=plan)
    original = _photo() + b"private trailing bytes"
    sent = _url(original)
    response = _post(client, key, [sent])
    assert response.status_code == 200, response.text
    share = snapshots.get_share(response.json()["share_id"], db=db)
    [copy] = snapshots.shared_pictures(share)
    assert copy.startswith(PREFIX)
    raw = base64.b64decode(copy[len(PREFIX):], validate=True)
    assert raw != original and b"private" not in raw
    with Image.open(BytesIO(raw)) as image:
        assert image.format == "JPEG" and not image.getexif()
        assert image.size == (20, 10) and image.getpixel((0, 0))[0] > 240
    assert "picture_copies" not in db.documents[("pending_results", key)]
    assert "picture_copies" not in snapshots.public_share_payload(share)
    db.full_document_log.clear()
    assert "picture_copies" not in snapshots.list_shares_for_owner(UID, db=db)[0]
    assert "picture_copies" not in snapshots.list_shares_for_admin(db=db)[0]
    assert not db.full_document_log
    assert sent not in response.text and copy not in response.text
    page = client.get(response.json()["path"])
    assert page.status_code == 200 and 'class="share-photos-grid"' in page.text
    assert page.text.count(copy) == 1 and sent not in page.text
    assert "Pictures selected by the person who shared this answer" in page.text
    assert copy not in page.text.split("</head>")[0]
    plain = _post(client, key, []).json()
    assert 'class="share-photos-grid"' not in client.get(plain["path"]).text
    monkeypatch.setattr("app.api.routers.share.is_user_admin", lambda uid: False)
    monkeypatch.setattr("app.services.watch_followers.delete_followers_for_share", lambda *args, **kwargs: 0)
    removed = client.delete("/api/share/" + response.json()["share_id"], headers={"Authorization": "Bearer token"})
    assert removed.status_code == 200
    gone = client.get(response.json()["path"])
    assert gone.status_code in {404, 410} and copy not in gone.text
    for extra in ({"status": "blocked"}, {"visibility": "private"}, {"answer_mode": ""},
                  {"latest_watch_run_id": "id"}, {"picture_copies": [b"not an image"]}):
        assert snapshots.shared_pictures({**share, **extra}) == []


def test_selections_and_order_have_separate_links_even_after_the_pending_result_is_gone(share_app):
    _, db, _ = share_app
    key = _pending(db)
    red, blue = _url(_photo()), _url(_photo("blue"))

    def publish(pictures):
        return snapshots.create_share_from_pending(UID, key, db=db, pictures=pictures)

    first = publish([red])
    assert "share_id" not in db.documents[("pending_results", key)]
    links = [first, publish([]), publish([red, blue]), publish([blue, red])]
    assert len({link["share_id"] for link in links}) == 4
    assert snapshots.shared_pictures(snapshots.get_share(links[1]["share_id"], db=db)) == []
    before = snapshots.get_share(first["share_id"], db=db)
    db.documents.pop(("pending_results", key))
    assert _pending(db) == key
    for pictures, link in zip(([red], [], [red, blue], [blue, red]), links, strict=True):
        assert publish(pictures) == {**link, "created": False}
    assert snapshots.get_share(first["share_id"], db=db) == before
    assert db.documents[("users", UID, "counters", "shares_daily")]["count"] == 4


def test_revoking_one_link_removes_only_its_copies_and_never_reactivates_it(share_app, monkeypatch):
    client, db, _ = share_app
    # The chat store double implements keyword filters only. Agent shares have no followers.
    monkeypatch.setattr("app.services.watch_followers.delete_followers_for_share", lambda *args, **kwargs: 0)
    key = _pending(db)
    red = _url(_photo())
    old = _post(client, key, [red]).json()["share_id"]
    other = _post(client, key, [_url(_photo("blue"))]).json()["share_id"]
    assert snapshots.shared_pictures(snapshots.get_share_cached(old, db=db))
    snapshots.revoke_share(old, UID, db=db)
    gone = snapshots.get_share_cached(old, db=db)
    assert gone["status"] == "revoked" and "picture_copies" not in gone
    assert snapshots.shared_pictures(snapshots.get_share(other, db=db))
    assert _post(client, key, [red]).json()["share_id"] != old
    snapshots.hard_delete_share(other, db=db)
    assert snapshots.get_share(other, db=db) is None


@pytest.mark.parametrize("invalid", [
    None, "image", {}, [False], [{"name": "photo"}], ["https://example.org/a.jpg"], [PREFIX + "%%"],
    [_url(b"fake")], [_url(_photo(fmt="PNG"))], [_url(_photo()[:-50])], [_url(_photo(size=(1601, 1)))],
    [_url(_photo())] * 21, [_url(_photo() + bytes(205_000))] * 2,
], ids=["null", "string", "map", "bool", "name", "url", "base64", "fake", "png", "truncated",
        "edge", "count", "bytes"])
def test_invalid_selections_leave_no_share_or_quota_charge(share_app, invalid):
    client, db, _ = share_app
    key = _pending(db)
    writes = len(db.write_log)
    response = _post(client, key, invalid)
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "invalid_pictures"
    assert len(db.write_log) == writes


def test_limits_include_the_answer_and_apply_only_to_new_publications(share_app, monkeypatch):
    client, db, _ = share_app
    key = _pending(db)
    images = [_url(_photo(size=(1600, 1)))] * 20
    monkeypatch.setattr(snapshots, "SHARE_DAILY_LIMIT", 1)
    first = _post(client, key, images)
    assert first.status_code == 200
    assert _post(client, key, images).json()["created"] is False
    assert _post(client, key, images[:-1]).status_code == 429
    monkeypatch.setattr(snapshots, "_SHARE_BUDGET", 100)
    assert _post(client, key, images[:-2]).status_code == 400
    assert db.documents[("users", UID, "counters", "shares_daily")]["count"] == 1


def test_copies_require_a_public_agent_answer_of_the_authenticated_owner(share_app):
    client, db, _ = share_app
    key = _pending(db)
    pictures = [_url(_photo())]
    with pytest.raises(snapshots.ShareError, match="your own"):
        snapshots.create_share_from_pending("someone else", key, db=db, pictures=pictures)
    with pytest.raises(snapshots.ShareError, match="public agent"):
        snapshots.create_share_from_pending(UID, key, db=db, visibility="private", pictures=pictures)
    pending = db.documents[("pending_results", key)]
    pending["latest_watch_run_id"] = "run"
    assert _post(client, key, pictures).status_code == 400
    pending.pop("latest_watch_run_id")
    pending.pop("answer_mode")
    assert _post(client, key, pictures).status_code == 400
    assert not any(path[0] == "shares" for path in db.documents)
