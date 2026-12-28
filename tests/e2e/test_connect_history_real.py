"""A question about earlier chats, asked in a chat on the user's computer: the
built page, the app with its Firestore emulator and the program with its own
line to the server (connect/chats_tool.mjs). The account has many chats at
consens, among them one from a year ago. Only the words of the plan are written
down here (tests/connect/scripted.mjs); every chat is made up.
"""
from datetime import datetime, timedelta, timezone
import json

import httpx
import pytest
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore
from google.cloud.firestore_v1.base_query import FieldFilter
from playwright.sync_api import expect
from test_connect_checks_real import CLAUDE, GPT, PORT, Computer, ask, empty_account, open_page
from test_connect_frontend import DESKTOP
from test_connect_real import UID, serving, until

from app.services import chat_text_search
from tests.e2e_worker import PROJECT_ID

YEAR = datetime.now(timezone.utc) - timedelta(days=365)
FORECAST = "Ich rechne damit, dass der **Leitzins der EZB** Ende 2026 bei 1,75 Prozent steht."
RATES, FOREIGN, TEMPORARY, GOOGLE = (letter * 32 for letter in "abcd")
WORDS = "Leitzins Prozent 2026"
OLD = "Welche Prognosen habe ich vor einem Jahr geschrieben?"
AGAIN = "Und was steht jetzt noch davon da?"
ANSWER = "Vor einem Jahr hast du 1,75 Prozent für Ende 2026 erwartet."
SCRIPT = {"models": {"chatgpt": GPT, "claude": CLAUDE}, "says": [
    {"ask": OLD, "answer": ANSWER, "uses": [
        ["search_chats", {"words": WORDS, "until": (YEAR + timedelta(days=5)).date().isoformat()}],
        ["read_chat", {"chat_id": RATES, "message": 4}],
        ["read_chat", {"chat_id": "saved_b_gold"}],
        ["search_chats", {"words": "Leitzins"}],
        ["read_chat", {"chat_id": FOREIGN}], ["read_chat", {"chat_id": TEMPORARY}], ["read_chat", {"chat_id": GOOGLE}]]},
    {"ask": AGAIN, "answer": "Nichts mehr.", "uses": [
        ["search_chats", {"words": WORDS}], ["search_chats", {"words": "Zinswende"}], ["search_chats", {"words": "Thema119"}], ["search_chats", {"words": "Chat 12"}]]}]}


def seeded():
    db = firestore.Client(project=PROJECT_ID, credentials=AnonymousCredentials())
    batch = db.bulk_writer()

    def chat(chat_id, title, said, at, uid=UID, **fields):
        user = db.collection("users").document(uid)
        batch.set(user.collection("chats").document(chat_id), {
            "status": "active", "title": title, "turn_count": len(said), "execution_mode": "agent", "latest_question": said[-1][0],
            "created_at": at, "updated_at": at, **fields})
        for position, (question, answer) in enumerate(said, 1):
            batch.set(user.collection("chats").document(chat_id).collection("turns").document(f"{position:032x}"), {
                "position": position, "status": "completed", "question": question, "assistant_response": answer, "execution_mode": "agent",
                "agent_settings": {"label": "Testmodell"}, "created_at": at})
        batch.set(user.collection("bookmarks").document(f"b_{chat_id[-8:]}"), {
            "chat_id": chat_id, "title": title, "query": said[-1][0], "timestamp": at, "mode": "Agent"})

    for number in range(1, 221):
        chat(f"{number:032x}", f"Chat {number}", [(f"Frage {number}", f"Antwort zu Thema{number}.")], datetime.now(timezone.utc) - timedelta(days=number))
    small = [(f"Nebenfrage {n}", f"Nebenantwort {n}") for n in range(1, 8)]
    chat(RATES, "Geldanlage", [*small[:3], ("Was erwartest du von der EZB?", FORECAST), *small[4:]], YEAR)
    chat(FOREIGN, "Fremd", [("Fremder Leitzins 2026", "Fremde 9 Prozent")], YEAR, uid="somebody-else")
    chat(TEMPORARY, "Temporär", [("Geheimer Leitzins 2026", "Geheime 8 Prozent")], YEAR, temporary=True)
    chat(GOOGLE, "Mails", [("Leitzins 2026 in meinen Mails", "7 Prozent laut Mail")], YEAR, google_data=True)
    # From before chats were saved: an entry that holds its texts itself.
    batch.set(db.collection("users").document(UID).collection("bookmarks").document("b_gold"), {
        "query": "Wo steht Gold 2026?", "title": "Gold", "timestamp": YEAR - timedelta(days=60),
        "responses": {"consensus": "Der Leitzins drückt Gold auf 2.900 Euro, minus 5 Prozent."}})
    batch.close()
    return db


@pytest.fixture()
def served(tmp_path):
    empty_account()
    folder = tmp_path / "script"
    folder.mkdir()
    (folder / "script.json").write_text(json.dumps(SCRIPT), encoding="utf-8")
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all", CONSENS_TEST_SCRIPT=str(folder)) as (base, log):
        computer = Computer(base, folder)
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


def used(computer):
    return [json.loads(line) for line in (computer.folder / "used").read_text(encoding="utf-8").splitlines()]


def test_a_forecast_from_a_year_ago_is_found_and_read_without_a_browser(browser, served):
    base, computer = served
    db = seeded()
    texts = db.collection("users").document(UID).collection(chat_text_search.COLLECTION)
    page = open_page(browser, base, DESKTOP)
    page.evaluate("() => App.agentChat.choosePlan(App.connect.entry(`plan:claude:claude-opus-5.6#${App.connect.devices()[0].id}`))")
    ask(page, OLD)
    expect(page.locator("#agentAnswerBody")).to_contain_text(ANSWER, timeout=60000)
    page.wait_for_function("() => !App.agentChat.answering()")

    found, read, gold, every, *hidden = used(computer)
    began = YEAR.date().isoformat()
    assert not found["failed"] and f'"Geldanlage" (chat_id {RATES})\nBegun {began}. ' in found["text"], found
    assert "Kept at consens. Messages: 7." in found["text"] and "Found in the answer to message 4: " in found["text"]
    assert "saved_b_gold" in found["text"] and "Not every chat" not in found["text"]
    assert not read["failed"] and FORECAST in read["text"] and "Answer (Testmodell)" in read["text"]
    assert not gold["failed"] and "2.900 Euro" in gold["text"]
    assert every["text"].count("chat_id ") == 2
    for one in hidden:
        assert one["failed"], one
    said = json.dumps(used(computer), ensure_ascii=False)
    for secret in ("Fremde", "Geheime", "laut Mail"):
        assert secret not in said
    # All of it lies in a few documents now, and none of what keeps to itself.
    packs = {doc.id: doc.to_dict() for doc in texts.stream() if doc.id.startswith("pack-")}
    assert packs and len(packs) <= 4
    kept = {key for pack in packs.values() for key in pack["chat_ids"]}
    assert RATES in kept and len(kept) == 222 and not {FOREIGN, TEMPORARY, GOOGLE} & kept

    # Deleted, renamed and turned into one with Google data, it is so for the next question.
    account = httpx.Client(base_url=base, headers={"Authorization": f"Bearer token-{UID}"}, timeout=30)
    account.request("DELETE", "/bookmark", json={"id_token": f"token-{UID}", "bookmarkId": f"b_{RATES[-8:]}"}).raise_for_status()
    account.request("DELETE", "/bookmark", json={"id_token": f"token-{UID}", "bookmarkId": "b_gold"}).raise_for_status()
    account.patch(f"/bookmarks/b_{7:08x}/title", json={"title": "Zinswende"}).raise_for_status()
    marked = f"{119:032x}"

    @firestore.transactional
    def mark(tx):
        chat_text_search.remove_on_google_mark(db, UID, marked, tx, 1)
        tx.update(db.collection("users").document(UID).collection("chats").document(marked), {"google_data": True})
    mark(db.transaction())

    def gone():
        now = [doc.to_dict() for doc in texts.where(filter=FieldFilter("pack", "==", True)).stream()]
        names = [name for pack in now for name in [*pack["chat_ids"], *pack["turns"]]]
        return len(names) > 400 and not any(name.startswith((RATES, "saved_b_gold", marked)) for name in names)
    until(gone)
    # A new message whose words are kept already: the search has nothing to add.
    fresh, user = "e" * 32, db.collection("users").document(UID)
    now = datetime.now(timezone.utc) + timedelta(minutes=1)
    user.collection("chats").document(fresh).set({"status": "active", "title": "Neu", "turn_count": 1, "execution_mode": "agent",
                                                  "latest_question": "Eine Giraffe?", "created_at": now, "updated_at": now})
    assert chat_text_search.index_turns(db, UID, fresh, "b_fresh", [{"id": "1" * 32, "position": 1, "question": "Eine Giraffe?", "consensus": "Ja."}])
    user.collection("bookmarks").document("b_fresh").set({"chat_id": fresh, "title": "Neu", "query": "Eine Giraffe?", "timestamp": now, "text_indexed": 1})
    ask(page, AGAIN)
    expect(page.locator("#agentAnswerBody")).to_contain_text("Nichts mehr.", timeout=60000)
    page.wait_for_function("() => !App.agentChat.answering()")
    left, renamed, mail, twelve = used(computer)[-4:]
    for one in (left, renamed, mail, twelve):
        assert "Not every chat" not in one["text"] and "could not be reached" not in one["text"], one
    assert texts.document("state").get().get("until") == now
    assert RATES not in left["text"] and "saved_b_gold" not in left["text"], left
    assert f'"Zinswende" (chat_id {7:032x})' in renamed["text"], renamed
    assert marked not in mail["text"], mail
    assert page.failures == []
    page.context.close()
