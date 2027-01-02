"""Mails and Telegram messages about tasks on the user's own computer
(services/planned_news.py): what comes in, what goes out and what stays there."""
import asyncio
import re
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from app.core import i18n, web_app
from app.core.rate_limit import api_uid_limiter
from app.services import mailer, notification_delivery as delivery, notification_outbox as outbox, planned_news, push, telegram_watch, user_settings, watch_scheduler
from app.services.connect_devices import FirestoreConnectDevices
from test_chat_history import FakeChatDatabase

UID, RUN = "owner", "a" * 32
NOW = datetime(2026, 12, 25, 8, tzinfo=timezone.utc)


@pytest.fixture
def db(monkeypatch):
    api_uid_limiter.reset()
    database = FakeChatDatabase()
    monkeypatch.setattr(planned_news, "db_firestore", database)
    monkeypatch.setattr(planned_news, "_pool", SimpleNamespace(submit=lambda work, *args: work(*args)))
    monkeypatch.setattr(watch_scheduler, "wake_watch_scheduler", lambda: None)
    return database


def items(db):
    return [data for path, data in db.documents.items() if outbox.OUTBOX_COLLECTION in repr(path)]


def computer(db, name="Mein Mac"):
    repo = FirestoreConnectDevices(db)
    _, code = repo.create_pairing(UID)
    return repo.pair(code, name=name, platform="mac", arch="", version="1.0.0")[1]["id"]


def test_only_a_run_with_its_id_is_a_task_and_only_a_plain_yes_writes():
    assert planned_news.task_of({"task": {"run": RUN, "mail": True, "telegram": 1}}) == {"run": RUN, "channels": ["email"]}
    for odd in (None, "x", [], {}, {"run": 7}, {"run": "../x"}, {"run": RUN + "\n"}):
        assert planned_news.task_of({"task": odd}) is None


def test_a_word_said_twice_is_one_message_and_a_question_is_another(db):
    task = {"run": RUN, "channels": ["email", "telegram"]}
    for said in ("waiting", "done", "done"):
        planned_news.write(UID, "d1", "pc_d1_c", said, task)
    kept = items(db)
    assert sorted((one["channel"], one["payload"]["said"]) for one in kept) == [
        ("email", "done"), ("email", "waiting"), ("telegram", "done"), ("telegram", "waiting")]
    # Nothing but the word and the chat's address is written down.
    assert all(set(one["payload"]) == {"said", "chat"} for one in kept)
    waiting = next(one for one in kept if one["payload"]["said"] == "waiting")
    assert waiting["deliver_until"] - waiting["created_at"] < timedelta(minutes=40)
    assert not planned_news.write(UID, "d1", "", "off", {"run": RUN, "channels": []})


def test_a_day_has_room_for_so_many(db, monkeypatch):
    monkeypatch.setattr(planned_news, "PER_DAY", 2)
    begun = [planned_news.write(UID, "d1", "", "done", {"run": f"{n:032x}", "channels": ["email"]}) for n in range(3)]
    assert begun == [True, True, False]


def attempt(db, device, said="done", chat="pc_d1_c", channel="email"):
    item = outbox.planned_item(uid=UID, device_id=device, chat=chat, said=said, run_id=RUN, channel=channel, now=NOW,
                               deliver_within=timedelta(hours=1))["data"]
    sent = []

    async def send(recipient, message):
        sent.append(message)
        return outbox.SENT, ""

    with (patch.object(delivery.channels.CHANNELS[channel], "reach", AsyncMock(return_value="me@example.org")),
          patch.object(delivery.channels.CHANNELS[channel], "send", send)):
        return asyncio.run(delivery.attempt(item, db=db, now=NOW)), sent


def test_the_mail_names_the_computer_and_leads_to_the_chat(db):
    outcome, [message] = attempt(db, computer(db))
    assert outcome == (outbox.SENT, "")
    text = message.get_body(("plain",)).get_content()
    assert "Mein Mac" in text and "/app#chat=pc_d1_c" in text and "/app/watches" in text


def test_an_account_that_switched_mail_off_gets_none_but_telegram_goes_on(db):
    device = computer(db)
    settings = user_settings.FirestoreUserSettingsRepository(db)
    settings.update(UID, {"watch_emails": False})
    assert attempt(db, device) == ((outbox.SKIPPED, "emails_off"), [])
    assert attempt(db, device, channel="telegram")[0] == (outbox.SENT, "")
    settings.update(UID, {"watch_emails": None})
    assert attempt(db, device)[0] == (outbox.SENT, "")


def test_a_choice_that_cannot_be_read_waits_instead_of_mailing(db):
    device = computer(db)
    with patch.object(user_settings.FirestoreUserSettingsRepository, "get", side_effect=RuntimeError("firestore down")):
        assert attempt(db, device) == ((outbox.RETRY, "settings_lookup"), [])


def test_what_has_no_chat_leads_to_scheduled(db):
    device = computer(db)
    for said in push.TASK_KINDS:
        _, [message] = attempt(db, device, said, chat="")
        assert "#chat=" not in message.get_body(("plain",)).get_content()
        _, [message] = attempt(db, device, said, chat="", channel="telegram")
        assert message.keyboard["inline_keyboard"][0][0]["url"].endswith("/app/watches")


def test_every_word_a_task_says_of_itself_has_its_own_everywhere():
    assert push.TASK_KINDS == {"off", "model_unavailable", "signed_out", "missed", "undecided", "goes_on", "helper"}
    worker = web_app.push_worker()
    for kind in push.TASK_KINDS:
        assert push.TTL_SECONDS[kind] and f'"{kind}"' in worker and kind in mailer.PLANNED
        assert i18n.t(push.TASK_WORDS[kind], "de") != push.TASK_WORDS[kind]
    abouts = {mailer.PLANNED[kind][1] for kind in push.TASK_KINDS}
    assert len(abouts) == len(push.TASK_KINDS)


def test_a_computer_that_is_no_longer_connected_writes_nothing(db):
    assert attempt(db, "gone") == ((outbox.SKIPPED, "computer_gone"), [])


@pytest.mark.parametrize("said", mailer.PLANNED)
def test_every_word_has_its_german_and_a_name_is_no_markup(said):
    mail = mailer.build_planned_message(recipient="me@example.org", said=said, computer="<b>Mac</b>", url="https://x.test/app",
                                        scheduled_url="https://x.test/app/watches", language="de")
    page = mail.get_body(("html",)).get_content()
    assert "<b>Mac" not in page and "&lt;b&gt;Mac" in page
    for text in mailer.PLANNED[said]:
        assert i18n.t(text, "de") != text
    assert not re.search(r"\{\w+\}", page)
    chat = telegram_watch.planned_message(said=said, computer="<b>Mac</b>", url="https://x.test/app", language="de")
    assert "<b>Mac" not in chat.text

def test_model_news_promises_neither_a_pause_nor_a_permanent_loss():
    for lang in ("de", "en"):
        for key in [*mailer.PLANNED["model_unavailable"], push.TASK_WORDS["model_unavailable"]]:
            assert not any(word in i18n.t(key, lang).lower() for word in ("paus", "no longer", "nicht mehr"))
        for key in [mailer.PLANNED["signed_out"][1], push.TASK_WORDS["signed_out"]]:
            assert "Claude" in i18n.t(key, lang)
