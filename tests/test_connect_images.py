"""Pictures for a chat on the user's computer (docs/connect.md): only where
the message named @Image, paid by the day's allowance, and nothing of them kept.
No model is called here: image_generation.create is a stand-in."""
import io
import logging
import threading
from types import SimpleNamespace

from fastapi.exceptions import HTTPException
from PIL import Image
import pytest

from test_connect_line import MARKER, OTHER, UID, headers, message, server, until  # noqa: F401 - pytest finds the server here
from usage_test_support import make_usage_repository
from app.api.routers import chat, connect as router_module, connect_images as images_router
from app.core import security
from app.services import agent_budget_config, agent_quota, connect_images as service, image_generation
from app.services.agent_background import AgentBackgroundRuns
from app.services.agent_budget_config import micro_eur

COST = 33_600_000


def photo(size=(400, 300), kind="PNG"):
    buffer = io.BytesIO()
    Image.new("RGB", size, "teal").save(buffer, kind)
    return buffer.getvalue()


class Provider:
    """A picture, an ImageError's code, or first a wait for ``gate``."""

    def __init__(self):
        self.code, self.asked, self.gate, self.ended = "", [], threading.Event(), 0
        self.gate.set()

    def create(self, prompt, *, shape, templates=(), api_key, cancellation, transport=None):
        self.asked.append(SimpleNamespace(prompt=prompt, shape=shape, templates=list(templates), key=api_key))
        try:
            while not self.gate.wait(0.01):
                cancellation.raise_if_cancelled()
        finally:
            self.ended += 1
        if self.code:
            raise image_generation.ImageError(self.code)
        return image_generation.Picture(b"\xff\xd8picture", "image/jpeg", *image_generation.SHAPES[shape], COST)


@pytest.fixture
def consens(server, monkeypatch):  # noqa: F811
    (repository, db), provider = make_usage_repository(), Provider()
    clock, consent = SimpleNamespace(now=1000.0), {UID, OTHER}
    images = service.ConnectImages(background=AgentBackgroundRuns(), clock=lambda: clock.now)
    left, remaining = SimpleNamespace(day=1_000_000), agent_quota.remaining_allowance

    def require_consent(uid):
        if uid not in consent:
            raise HTTPException(403, {"error": "x", "error_code": security.AI_CONSENT_REQUIRED})

    server.hub.on_drop = images.drop
    for name, value in {"connect_images": images, "require_ai_consent": require_consent, "resolve_developer_api_keys": lambda: {},
                        "openrouter_api_key": lambda keys: "key"}.items():
        monkeypatch.setattr(router_module, name, value)
    monkeypatch.setattr(images_router, "connect_images", images)
    monkeypatch.setattr(images_router, "WAIT_SECONDS", 0.3)
    monkeypatch.setattr(router_module.agent_quota, "remaining_allowance", lambda db, uid, **_: left.day)
    monkeypatch.setattr(chat, "run_usage_repository", repository)
    monkeypatch.setattr(chat, "ledger_tier", lambda uid, tier: tier)
    monkeypatch.setattr(image_generation, "create", provider.create)
    server.app.include_router(images_router.router)

    def computer(**options):
        return server.connected(hello={"consens_helpers": True, "consens_images": True}, **options)

    def named(computer, run="r-1", status=200, saved=False, **fields):
        waiting = server.ask(computer, "POST", "agent", json=message(client_request_id=run, **{"consens_images": True, **fields}))
        request, _ = computer.request()
        computer.answer(request, {"ok": 1}, status=status, type="application/json" if saved or status != 200 else "text/event-stream")
        return waiting.result(5)

    def call(computer, method, path="", token=None, **options):
        return server.client.request(method, f"/connect/images{path}", headers={"Authorization": f"Bearer {token or computer.token}"}, **options)

    def begin(computer, number=1, *, run="r-1", prompt="Ein Boot", **more):
        return call(computer, "POST", json={"id": f"{number:032x}", "run": run, "prompt": prompt, **more})

    yield SimpleNamespace(provider=provider, images=images, consent=consent, clock=clock, left=left, remaining=remaining, db=db, computer=computer, named=named,
                          call=call, begin=begin, monkeypatch=monkeypatch,
                          book=lambda: next((data for path, data in db.documents.items() if path[-1].startswith("agent_tokens_")), {}))
    provider.gate.set()


def look(consens, computer, number=1):
    """What the computer has in the end: the response with the picture or a code."""
    while True:
        response = consens.call(computer, "GET", f"/{number:032x}")
        if response.headers["content-type"] == "image/jpeg" or response.json().get("state") != "working":
            return response


def test_a_picture_is_made_for_this_answer_and_the_day_pays_it_once(server, consens):  # noqa: F811
    computer = consens.computer()
    assert computer.welcome["consens_images"] is True
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert device["consens_images"] is True
    assert consens.named(computer).status_code == 200
    consens.provider.gate.clear()
    begun = consens.begin(computer, shape="16:9")
    assert begun.json() == {"state": "working", "width": 1344, "height": 756}
    consens.provider.gate.set()
    made = look(consens, computer)
    assert (made.content, made.headers["x-image-size"], made.headers["cache-control"]) == (b"\xff\xd8picture", "1344x756", "private, no-store")
    [asked] = consens.provider.asked
    assert (asked.prompt, asked.shape, asked.templates, asked.key) == ("Ein Boot", "16:9", [], "key")
    book = consens.book()
    assert (book["used"], book["pipeline_holds"]) == (micro_eur(COST), {})
    # Asked for again it is the same one. Once the computer has it, nothing of it is here and it never begins again.
    assert consens.begin(computer).json()["state"] == "made"
    assert consens.call(computer, "DELETE", f"/{1:032x}").status_code == 204
    assert consens.images._pictures == {}
    assert consens.call(computer, "GET", f"/{1:032x}").status_code == 404
    assert consens.begin(computer).json() == {"state": "failed", "code": "interrupted"}
    assert len(consens.provider.asked) == 1 and consens.book()["used"] == micro_eur(COST)


def test_a_photo_goes_along_smaller_and_gives_its_shape(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer)
    assert consens.begin(computer, templates=2).json() == {"state": "waiting"}
    first = consens.call(computer, "PUT", f"/{1:032x}/templates/0", content=photo((3000, 2000)))
    assert first.json() == {"state": "waiting", "width": 1264, "height": 848}
    assert not consens.provider.asked
    second = consens.call(computer, "PUT", f"/{1:032x}/templates/1", content=photo(kind="JPEG"))
    assert second.json()["state"] in {"working", "made"}
    assert look(consens, computer).status_code == 200
    [asked] = consens.provider.asked
    sizes = [Image.open(io.BytesIO(raw)).size for raw in asked.templates]
    assert (asked.shape, sizes) == ("3:2", [(1536, 1024), (400, 300)])


def test_what_is_no_picture_ends_it_without_a_call(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer)
    consens.begin(computer, templates=1)
    said = consens.call(computer, "PUT", f"/{1:032x}/templates/0", content=b"<svg/>" * 50).json()
    assert (said["state"], said["code"]) == ("failed", "template")
    assert consens.call(computer, "PUT", f"/{1:032x}/templates/0", content=b"x" * (5 * 1024 * 1024 + 1)).status_code == 413
    assert not consens.provider.asked and not consens.book()


def test_nothing_is_made_that_the_message_did_not_allow(server, consens):  # noqa: F811
    computer, other = consens.computer(), consens.computer()
    stranger = consens.computer(uid=OTHER)
    refused = {"state": "failed", "code": "not_allowed"}
    assert consens.begin(computer).json() == refused
    consens.named(computer)
    for one, run in ((other, "r-1"), (stranger, "r-1"), (computer, "r-2")):
        assert consens.begin(one, run=run).json() == refused
    # A message without @Image, one the computer refused, and one it had answered before.
    consens.named(computer, run="r-3", consens_images=False)
    consens.named(computer, run="r-4", status=409)
    consens.named(computer, run="r-5", saved=True)
    for run in ("r-3", "r-4", "r-5"):
        assert consens.begin(computer, run=run).json() == refused
    # The end of the answer ends what it allowed, and an hour does.
    computer.send(t="helper_over", run="r-1")
    until(lambda: consens.begin(computer).json() == refused)
    consens.named(computer, run="r-6")
    consens.clock.now += service.ALLOWED_SECONDS + 1
    assert consens.begin(computer, run="r-6").json() == refused
    assert consens.call(computer, "POST", token="nobody", json={}).status_code in {401, 422, 503}
    assert not consens.provider.asked


def test_another_computer_sees_nothing_of_it(server, consens):  # noqa: F811
    computer, other = consens.computer(), consens.computer()
    consens.named(computer)
    consens.begin(computer)
    until(lambda: consens.provider.ended)
    assert consens.call(other, "GET", f"/{1:032x}").status_code == 404
    consens.call(other, "DELETE", f"/{1:032x}")
    assert look(consens, computer).content == b"\xff\xd8picture"


def test_four_pictures_of_one_message_and_eight_attempts(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer)
    consens.provider.code = "refused"
    for number in range(1, 5):
        consens.begin(computer, number)
        assert look(consens, computer, number).json()["code"] == "refused"
        consens.call(computer, "DELETE", f"/{number:032x}")
    assert consens.book().get("used", 0) == 0 and consens.book()["pipeline_holds"] == {}
    consens.provider.code = ""
    for number in range(5, 9):
        consens.begin(computer, number)
        assert look(consens, computer, number).status_code == 200
    assert consens.begin(computer, 9).json()["code"] == "limit"
    consens.named(computer, run="r-2")
    consens.provider.code = "timeout"
    for number in range(11, 19):
        consens.images.forget(consens.images.find(UID, computer.id, f"{number - 6:032x}")) if number < 15 else None
        consens.begin(computer, number, run="r-2")
        assert look(consens, computer, number).json()["code"] == "timeout"
        consens.call(computer, "DELETE", f"/{number:032x}")
    assert consens.begin(computer, 19, run="r-2").json()["code"] == "calls"
    assert consens.book()["used"] == 4 * micro_eur(COST)


def test_a_day_without_room_is_said_before_the_call(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer)
    consens.left.day = micro_eur(image_generation.NEEDED_NANOS) - 1
    assert consens.begin(computer).json()["code"] == "allowance_reached"
    assert not consens.provider.asked


@pytest.mark.parametrize("tier", ["free", "pro"])
def test_the_rest_of_the_day_makes_as_many_as_it_has_room_for(server, consens, monkeypatch, tier):  # noqa: F811
    need, config = micro_eur(image_generation.NEEDED_NANOS), agent_budget_config.get_config(consens.db)
    ledger = agent_quota.quota_ref(consens.db, UID, agent_quota.period_key(config))
    consens.db.documents[ledger.path] = {"used": agent_budget_config.limit_for(config, tier) - 2 * need}
    monkeypatch.setattr(router_module, "get_user_tier", lambda uid: tier)
    monkeypatch.setattr(router_module.agent_quota, "remaining_allowance",
                        lambda db, uid, **_: consens.remaining(consens.db, uid, tier=tier))
    computer = consens.computer()
    consens.named(computer)
    consens.provider.gate.clear()
    # The ones still being made have their place on the day, once each.
    for number in (1, 2):
        assert consens.begin(computer, number).json()["state"] == "working"
        until(lambda: len(consens.provider.asked) == number)
    assert consens.begin(computer, 3).json()["code"] == "allowance_reached"
    consens.provider.gate.set()
    assert [look(consens, computer, number).status_code for number in (1, 2)] == [200, 200]


def test_stop_ends_the_request_and_costs_nothing(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer)
    consens.provider.gate.clear()
    consens.begin(computer)
    until(lambda: consens.provider.asked)
    assert consens.call(computer, "GET", f"/{1:032x}").json()["state"] == "working", "the wait has an end"
    consens.call(computer, "DELETE", f"/{1:032x}")
    until(lambda: consens.provider.ended)
    until(lambda: consens.book()["pipeline_holds"] == {})
    assert consens.book().get("used", 0) == 0 and consens.images._pictures == {}


def test_the_end_of_the_answer_and_a_removed_computer_end_it_as_well(server, consens):  # noqa: F811
    for number, ends in enumerate((lambda one: one.send(t="helper_over", run="r-1"), lambda one: server.hub.drop(UID, one.id, "revoked")), 1):
        computer = consens.computer()
        consens.named(computer)
        consens.provider.gate.clear()
        consens.begin(computer)
        until(lambda: len(consens.provider.asked) == number)
        ends(computer)
        until(lambda: consens.provider.ended == number)
        assert consens.images._pictures == {}


def test_a_restart_is_told_and_nothing_is_paid(server, consens):  # noqa: F811
    computer = consens.computer()
    consens.named(computer)
    consens.provider.gate.clear()
    consens.begin(computer)
    until(lambda: consens.provider.asked)
    consens.images.find(UID, computer.id, f"{1:032x}").interrupt()
    assert look(consens, computer).json()["code"] == "interrupted"
    assert consens.book().get("used", 0) == 0


def test_so_many_pictures_and_templates_are_held_at_a_time(server, consens, monkeypatch):  # noqa: F811
    computer = consens.computer()
    consens.named(computer)
    monkeypatch.setattr(service, "TEMPLATE_BYTES", 10)
    consens.begin(computer, templates=1)
    assert consens.call(computer, "PUT", f"/{1:032x}/templates/0", content=photo()).json()["code"] == "busy"
    monkeypatch.setattr(service, "MOST_HELD", 1)
    assert consens.begin(computer, 2).json()["code"] == "busy"
    consens.call(computer, "DELETE", f"/{1:032x}")
    assert consens.begin(computer, 2).json()["state"] in {"working", "made"}


def test_a_picture_that_cannot_begin_gives_its_place_on_the_day_back(server, consens, monkeypatch):  # noqa: F811
    held = []

    def broken(uid, key):
        held.append(consens.book()["pipeline_holds"])
        raise RuntimeError("store")
    monkeypatch.setattr(chat.run_usage_repository, "consume", broken)
    computer = consens.computer()
    consens.named(computer)
    consens.begin(computer)
    assert look(consens, computer).json()["code"] == "busy"
    assert len(held) == 1 and held[0] and not consens.provider.asked
    assert (consens.book().get("used", 0), consens.book()["pipeline_holds"]) == (0, {})


def test_the_picture_goes_after_a_while_by_itself(server, consens, monkeypatch):  # noqa: F811
    monkeypatch.setattr(service, "KEEP_SECONDS", 0.2)
    computer = consens.computer()
    consens.named(computer)
    consens.begin(computer)
    until(lambda: consens.provider.ended)
    until(lambda: consens.images._pictures == {})


def test_a_message_that_cannot_have_pictures_does_not_go_out(server, consens, monkeypatch):  # noqa: F811
    computer = consens.computer()
    send = lambda: server.ask(computer, "POST", "agent", json=message(client_request_id="r-1", consens_images=True)).result(5)  # noqa: E731
    consens.consent.clear()
    assert send().json()["error_code"] == security.AI_CONSENT_REQUIRED
    consens.consent.add(UID)
    monkeypatch.setenv("IMAGE_GENERATION", "0")
    refused = send()
    assert (refused.status_code, refused.json()["code"]) == (422, "image_unavailable")
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert "consens_images" not in device
    assert "consens_images" not in consens.computer().welcome


def test_an_older_program_gets_the_message_and_no_permission(server, consens):  # noqa: F811
    computer = server.connected(hello={"consens_helpers": True})
    assert consens.named(computer).status_code == 200
    [device] = server.client.get("/agent/connect", headers=headers()).json()["devices"]
    assert "consens_images" not in device
    assert consens.begin(computer).json()["code"] == "not_allowed"


def test_the_logs_say_nothing_of_the_content(server, consens, caplog):  # noqa: F811
    caplog.set_level(logging.DEBUG)
    computer = consens.computer()
    consens.named(computer)
    consens.begin(computer, prompt=f"{MARKER} am See")
    look(consens, computer)
    assert MARKER not in caplog.text and MARKER not in repr(consens.db.documents) and MARKER not in repr(server.db.documents)
