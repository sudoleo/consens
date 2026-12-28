"""The handbook for the AI of a chat on the user's computer (routers/connect_handbook.py)."""
import pytest

from test_connect_line import server  # noqa: F401 - pytest finds the server here
from app.api.routers import connect_handbook
from app.services import handbook


@pytest.fixture
def asked(server, monkeypatch):  # noqa: F811
    server.app.include_router(connect_handbook.router)
    readers = []

    def reader_for(uid, **options):
        readers.append((uid, options["chat"]))
        return handbook.Reader("de", "free", {"own_plans": True}, options["chat"])
    monkeypatch.setattr(handbook, "reader_for", reader_for)
    computer = server.connected()

    def ask(body, token=computer.token):
        return server.client.post("/connect/handbook", json=body, headers={"Authorization": f"Bearer {token}"})
    return ask, readers, computer


def test_a_computer_reads_the_handbook_for_its_account(asked):
    ask, readers, computer = asked
    assert computer.welcome["consens_handbook"] is True
    response = ask({"question": "Wie mache ich die Änderungen rückgängig?"})
    assert response.status_code == 200 and response.headers["cache-control"] == "private, no-store"
    assert response.json()["sections"][0]["title"] == handbook.sections()["plan-undo"].title
    assert [chat for _, chat in readers] == [handbook.PLAN]
    assert "topics" in ask({}).json()


def test_nobody_else_reads_it_and_no_novel_is_taken(asked):
    ask, readers, _ = asked
    assert ask({"question": "x"}, token="wrong").status_code in (401, 403)
    assert ask({"question": "x" * (handbook.QUESTION_CHARS + 1)}).status_code == 422
    assert ask({"question": "x", "uid": "someone"}).status_code == 422
    assert not readers
