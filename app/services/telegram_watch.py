"""Per-user Telegram connection and Consensus Watch delivery helpers."""

from __future__ import annotations

import hashlib
import hmac
import html
import logging
import os
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from google.cloud.firestore_v1.base_query import FieldFilter

from app.core.site import SITE_URL
from app.core.observability import safe_exception
from app.core.security import db_firestore, get_user_tier
from app.services import (
    mailer,
    notification_markdown,
    persistence_guard,
    share_snapshots,
    telegram_notifier,
    watch_service,
)


CONNECTIONS_COLLECTION = "telegram_connections"
CHATS_COLLECTION = "telegram_chats"
LINKS_COLLECTION = "telegram_link_tokens"
DELIVERIES_COLLECTION = "telegram_watch_deliveries"
LINK_TTL_MINUTES = 10
MUTE_HOURS = 24
DELIVERY_RETENTION_DAYS = 90
BOT_USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{5,64}$")
WEBHOOK_SECRET_RE = re.compile(r"^[A-Za-z0-9_-]{16,256}$")


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _username() -> str:
    return str(os.environ.get("TELEGRAM_BOT_USERNAME") or "").strip().lstrip("@")


def webhook_secret() -> str:
    return str(os.environ.get("TELEGRAM_WEBHOOK_SECRET") or "").strip()


def is_configured() -> bool:
    return bool(
        telegram_notifier.bot_token()
        and BOT_USERNAME_RE.fullmatch(_username())
        and WEBHOOK_SECRET_RE.fullmatch(webhook_secret())
    )


def verify_webhook_secret(candidate: str) -> bool:
    # As bytes: compare_digest raises TypeError for a str with non-ASCII
    # characters, and a header can carry any Latin-1 character.
    expected = webhook_secret()
    return bool(expected and hmac.compare_digest(expected.encode("utf-8"), str(candidate or "").encode("utf-8")))


def ensure_webhook_configured() -> dict:
    """Best-effort startup registration for the per-user bot webhook."""
    if not is_configured():
        return {"status": "skipped_not_configured"}
    result = telegram_notifier.call_bot_api("setWebhook", {
        "url": SITE_URL + "/api/telegram/webhook",
        "secret_token": webhook_secret(),
        "allowed_updates": ["message", "callback_query"],
        "drop_pending_updates": False,
    })
    if result.get("status") != "sent":
        logging.warning("Telegram Watch webhook registration did not succeed: %s", result.get("status"))
    return result


def cleanup_expired_metadata(*, now=None, db=None, max_items=500) -> int:
    """Bound stale link-token and delivery metadata growth."""
    db = db if db is not None else db_firestore
    now = now or utcnow()
    deleted = 0
    cutoffs = (
        (LINKS_COLLECTION, "expires_at", now),
        (DELIVERIES_COLLECTION, "created_at", now - timedelta(days=DELIVERY_RETENTION_DAYS)),
    )
    for collection_name, field, cutoff in cutoffs:
        query = db.collection(collection_name).where(
            filter=FieldFilter(field, "<=", cutoff)
        ).limit(max_items)
        for snap in query.stream():
            snap.reference.delete()
            deleted += 1
    return deleted


def run_startup_maintenance() -> dict:
    """Non-readiness-blocking maintenance invoked once per app start."""
    try:
        cleanup_expired_metadata()
    except Exception as exc:
        logging.error(
            "Telegram metadata cleanup failed on startup category=%s",
            safe_exception(exc),
        )
    return ensure_webhook_configured()


def _digest(value) -> str:
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()


def _serialize_connection(data: dict | None) -> dict:
    data = data or {}
    linked = bool(data.get("enabled") and data.get("chat_id"))
    configured = is_configured()
    return {
        "configured": configured,
        "linked": linked,
        "connected": bool(configured and linked),
        "telegram_username": str(data.get("telegram_username") or ""),
        "telegram_first_name": str(data.get("telegram_first_name") or ""),
        "linked_at": (
            data["linked_at"].isoformat()
            if isinstance(data.get("linked_at"), datetime) else ""
        ),
    }


def get_connection(uid: str, db=None) -> dict:
    db = db if db is not None else db_firestore
    snap = db.collection(CONNECTIONS_COLLECTION).document(uid).get()
    return _serialize_connection(snap.to_dict() if snap.exists else None)


def create_link(uid: str, *, now=None, db=None) -> dict:
    if not is_configured():
        raise watch_service.WatchError(
            "telegram_not_configured", "Telegram notifications are not configured yet."
        )
    db = db if db is not None else db_firestore
    now = now or utcnow()
    token = secrets.token_urlsafe(24)
    token_ref = db.collection(LINKS_COLLECTION).document(_digest(token))
    token_data = {
        "uid": uid,
        "created_at": now,
        "expires_at": now + timedelta(minutes=LINK_TTL_MINUTES),
    }

    def persist(transaction):
        persistence_guard.ensure_account_write_allowed(
            uid=uid, db=db, transaction=transaction
        )
        transaction.set(token_ref, token_data)

    watch_service._run_transaction(db, persist)
    return {
        "url": f"https://t.me/{quote(_username())}?start={quote(token)}",
        "expires_at": (now + timedelta(minutes=LINK_TTL_MINUTES)).isoformat(),
    }


def _connection_payload(uid: str, chat: dict, sender: dict, now: datetime) -> dict:
    return {
        "uid": uid,
        "chat_id": str(chat.get("id")),
        "telegram_user_id": str(sender.get("id")),
        "telegram_username": str(sender.get("username") or "")[:64],
        "telegram_first_name": str(sender.get("first_name") or "")[:80],
        "enabled": True,
        "linked_at": now,
        "blocked_at": None,
    }


def _consume_link_without_transaction(token_ref, connection_ref, chat_ref, payload, now):
    token_snap = token_ref.get()
    token_data = token_snap.to_dict() if token_snap.exists else None
    if not token_data:
        raise watch_service.WatchError("invalid_token", "This Telegram link is invalid.")
    if not isinstance(token_data.get("expires_at"), datetime) or token_data["expires_at"] < now:
        token_ref.delete()
        raise watch_service.WatchError("expired_token", "This Telegram link has expired.")
    chat_snap = chat_ref.get()
    chat_data = chat_snap.to_dict() if chat_snap.exists else None
    if chat_data and chat_data.get("uid") != payload["uid"]:
        raise watch_service.WatchError(
            "telegram_already_linked", "This Telegram account is already linked elsewhere."
        )
    old_snap = connection_ref.get()
    old_data = old_snap.to_dict() if old_snap.exists else None
    token_ref.delete()
    connection_ref.set(payload)
    chat_ref.set({"uid": payload["uid"], "chat_id": payload["chat_id"]})
    return old_data


def consume_link(token: str, chat: dict, sender: dict, *, now=None, db=None) -> dict:
    db = db if db is not None else db_firestore
    now = now or utcnow()
    if str(chat.get("type") or "") != "private" or not chat.get("id") or not sender.get("id"):
        raise watch_service.WatchError(
            "private_chat_required", "Connect consens.io from a private chat with the bot."
        )
    token_ref = db.collection(LINKS_COLLECTION).document(_digest(token))
    token_snap = token_ref.get()
    token_data = token_snap.to_dict() if token_snap.exists else None
    if not token_data:
        raise watch_service.WatchError("invalid_token", "This Telegram link is invalid.")
    uid = str(token_data.get("uid") or "")
    payload = _connection_payload(uid, chat, sender, now)
    connection_ref = db.collection(CONNECTIONS_COLLECTION).document(uid)
    chat_ref = db.collection(CHATS_COLLECTION).document(_digest(payload["chat_id"]))

    supports_transactions = callable(getattr(db, "run_transaction", None)) or hasattr(
        db, "transaction"
    )
    if not supports_transactions:
        # Compatibility seam for minimal unit-test stores. Production always
        # uses the transactional branch below.
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db)
        old_data = _consume_link_without_transaction(
            token_ref, connection_ref, chat_ref, payload, now,
        )
    else:
        def consume(tx):
            persistence_guard.ensure_account_write_allowed(
                uid=uid, db=db, transaction=tx
            )
            link_snap = token_ref.get(transaction=tx)
            link_data = link_snap.to_dict() if link_snap.exists else None
            if not link_data:
                raise watch_service.WatchError("invalid_token", "This Telegram link is invalid.")
            if not isinstance(link_data.get("expires_at"), datetime) or link_data["expires_at"] < now:
                raise watch_service.WatchError("expired_token", "This Telegram link has expired.")
            current_chat = chat_ref.get(transaction=tx)
            current_chat_data = current_chat.to_dict() if current_chat.exists else None
            if current_chat_data and current_chat_data.get("uid") != uid:
                raise watch_service.WatchError(
                    "telegram_already_linked", "This Telegram account is already linked elsewhere."
                )
            old_connection = connection_ref.get(transaction=tx)
            old_data = old_connection.to_dict() if old_connection.exists else None
            tx.delete(token_ref)
            if old_data and str(old_data.get("chat_id") or "") != payload["chat_id"]:
                tx.delete(db.collection(CHATS_COLLECTION).document(_digest(old_data["chat_id"])))
            tx.set(connection_ref, payload)
            tx.set(chat_ref, {"uid": uid, "chat_id": payload["chat_id"]})
            return old_data

        old_data = watch_service._run_transaction(db, consume)
    if old_data and str(old_data.get("chat_id") or "") != payload["chat_id"] and not supports_transactions:
        db.collection(CHATS_COLLECTION).document(_digest(old_data["chat_id"])).delete()
    return _serialize_connection(payload)


def disconnect(uid: str, db=None) -> dict:
    db = db if db is not None else db_firestore
    ref = db.collection(CONNECTIONS_COLLECTION).document(uid)

    def unlink(tx):
        data = ref.get(transaction=tx).to_dict() or {}
        if data.get("chat_id"):
            chat = db.collection(CHATS_COLLECTION).document(_digest(data["chat_id"]))
            # A retry may find the chat already linked to a different account.
            if (chat.get(transaction=tx).to_dict() or {}).get("uid") == uid:
                tx.delete(chat)
        tx.delete(ref)

    watch_service._run_transaction(db, unlink)
    return _serialize_connection(None)


def delete_user_data(uid: str, db=None) -> None:
    """Idempotently remove connection, pending links and delivery metadata."""
    db = db if db is not None else db_firestore
    disconnect(uid, db=db)
    for collection_name in (LINKS_COLLECTION, DELIVERIES_COLLECTION):
        collection = db.collection(collection_name)
        try:
            query = collection.where(filter=FieldFilter("uid", "==", uid))
        except TypeError:
            query = collection.where("uid", "==", uid)
        for snap in query.stream():
            snap.reference.delete()


def _connection_by_chat(chat_id, db=None) -> dict | None:
    db = db if db is not None else db_firestore
    chat_id = str(chat_id or "")
    mapping = db.collection(CHATS_COLLECTION).document(_digest(chat_id)).get()
    mapping_data = mapping.to_dict() if mapping.exists else None
    if not mapping_data:
        return None
    connection = db.collection(CONNECTIONS_COLLECTION).document(mapping_data["uid"]).get()
    data = connection.to_dict() if connection.exists else None
    if not data or not data.get("enabled") or str(data.get("chat_id")) != chat_id:
        return None
    return data


def _watch_url(watch: dict) -> str:
    """The watch itself, like the mails link it: a private page goes through
    the app's sign-in and comes back to it (mailer.owner_page_path)."""
    private = watch.get("visibility") == "private"
    path = share_snapshots.share_path(
        "" if private else watch.get("share_slug") or "", watch.get("share_id") or "",
    )
    return SITE_URL + mailer.owner_page_path(path, private=private)


def _escape(value, *, limit: int = 1_200) -> str:
    """Escape first, cut second — and never leave half an entity behind,
    which Telegram would reject as broken markup."""
    escaped = html.escape(" ".join(str(value or "").split()), quote=False)
    if len(escaped) <= limit:
        return escaped
    return re.sub(r"&[#\w]*$", "", escaped[:limit]).rstrip() + "…"


def _quote_block(text: str, *, limit: int = 1_200) -> str:
    """Telegram's own collapse: long text folds behind "expand" in the chat."""
    escaped = html.escape(str(text or "").strip(), quote=False)
    expandable = " expandable" if len(escaped) > 220 else ""
    if len(escaped) > limit:
        escaped = re.sub(r"&[#\w]*$", "", escaped[:limit]).rstrip() + "…"
    return f"<blockquote{expandable}>{escaped}</blockquote>"


# Same sentences as the e-mails (mailer._CAUSE_SENTENCES), shortened for chat.
_CAUSE_LINES = {
    "new_evidence": "New evidence the earlier answer did not have.",
    "reassessment": "Same evidence read differently, confirmed by a second check.",
    "model_change": "The answering models changed, confirmed by a second check.",
}


def _why_block(delta: dict, *, reason: str = "", sources=None) -> str:
    """One "Why": the reason, then the sources that carry it."""
    line = reason or _CAUSE_LINES.get(str(delta.get("cause") or ""), "")
    sources = [
        item for item in (delta.get("sources") if sources is None else sources) or []
        if isinstance(item, dict) and str(item.get("url") or "").startswith(("http://", "https://"))
    ][:3]
    if not line and not sources:
        return ""
    rows = [_escape(line)] if line else []
    rows += [
        f'• <a href="{html.escape(item["url"], quote=True)}">'
        f'{_escape(item.get("title") or item["url"], limit=120)}</a>'
        for item in sources
    ]
    return "<b>Why</b>\n" + "\n".join(rows)


_LINK = re.compile(r'<a\s+href="([^"]*)"[^>]*>(.*?)</a>', re.S)


def _strip_markup(text: str) -> str:
    """The plain-text resend: the same words, a link as "title (url)"."""
    def link(match):
        title = re.sub(r"<[^>]+>", "", match.group(2)).strip()
        url = html.unescape(match.group(1))
        return f"{title} ({url})" if title and title != url else url
    return html.unescape(re.sub(r"<[^>]+>", "", _LINK.sub(link, str(text or ""))))


def _answer_block(result: dict, *, limit: int = 0) -> str:
    """The answer as Telegram can show it (bold, italic, links, lists),
    folded behind "expand" in the chat."""
    consensus = str(result.get("consensus") or "").strip()
    if not consensus:
        return ""
    rendered = notification_markdown.answer_telegram(
        consensus, sources=result.get("consensus_sources") or [], limit=limit or ANSWER_MARKUP_LIMIT,
    )
    if not rendered:
        return ""
    return f"<b>The answer</b>\n<blockquote expandable>{rendered}</blockquote>"


# Markup budget of the answer at most; _notification_text gives it only the
# room the other blocks leave under Telegram's 4,096 visible characters, and
# telegram_notifier.clip_html never cuts inside a tag.
ANSWER_MARKUP_LIMIT = 1_500


def _notification_text(kind: str, watch: dict, result: dict, *, plain: bool = False) -> str:
    """Headline, what changed, why, what held, the goal, then the question.

    Same order and words as the e-mails: the first lines carry the news, the
    question sits at the bottom in a quote that Telegram folds when long. No
    agreement score: it is not a reason to message anyone.

    ``plain`` is the resend without markup. A link there reads "title (url)",
    longer than the link was, so the room is measured on that text: the
    answer takes what is left, the news gives way if it must, and the
    question at the bottom is never what Telegram cuts.
    """
    question = str(watch.get("question") or "Your Watch")
    delta = result.get("delta") or {}
    blocks = []
    if kind == "condition":
        blocks.append("<b>What you were waiting for happened</b>")
        blocks.append("<b>You were waiting for</b>\n" + _escape(watch.get("condition") or ""))
        blocks.append(_why_block(
            {}, reason=str(result.get("condition_reason") or "The new answer reports the goal as met."),
            sources=result.get("condition_sources") or [],
        ))
    elif kind == "paused_error":
        blocks.append("<b>This watch was paused</b>")
        blocks.append(
            "Three looks in a row could not be completed. Nothing was lost: "
            "resume it here or on consens.io and it continues the same history."
        )
    else:
        moved = kind == "change" or bool(result.get("moved"))
        blocks.append("<b>The answer moved</b>" if moved else "<b>New look</b>")
        blocks.append("<b>What changed</b>\n" + _escape(
            delta.get("summary") if moved else "Nothing moved on evidence in this look."
        ))
        why = _why_block(delta) if moved else ""
        if why:
            blocks.append(why)
        if delta.get("held"):
            blocks.append("<b>What held</b>\n" + _escape(delta["held"], limit=400))
        if delta.get("goal"):
            blocks.append("<b>Waiting for</b>\n" + _escape(delta["goal"], limit=400))
    question_block = "<b>Question</b>\n" + _quote_block(question, limit=900)
    blocks = [block for block in blocks if block]
    length = telegram_notifier.visible_length
    if plain:
        blocks = [_strip_markup(block) for block in blocks]
        question_block = _strip_markup(question_block)
        length = telegram_notifier.plain_length
        room = telegram_notifier.TEXT_LIMIT - length(question_block) - 2
        news = "\n\n".join(blocks)
        if length(news) > room:
            cut = telegram_notifier.clip_plain(news, room - 1)
            if " " in cut[-80:]:
                cut = cut.rsplit(" ", 1)[0]
            blocks = [cut.rstrip() + "…"]
    text = "\n\n".join(blocks + [question_block])
    if kind in {"every_run", "condition"}:
        # The answer takes the room the news and the question leave, so the
        # whole message stays within Telegram's limit and the question at
        # the bottom is never the part that gets cut. Too little room: the
        # page has the answer ("Open watch"). Its markup budget bounds its
        # plain text too: "title (url)" is shorter than the <a> it was.
        room = telegram_notifier.TEXT_LIMIT - length(text) - 40
        answer = _answer_block(result, limit=min(ANSWER_MARKUP_LIMIT, room)) if room >= 200 else ""
        if answer:
            text = "\n\n".join(blocks + [_strip_markup(answer) if plain else answer, question_block])
    return text


def _action_row(watch_id: str, *, paused: bool) -> list[dict]:
    if paused:
        return [{"text": "Resume watch", "callback_data": f"wr:{watch_id}"}]
    return [
        {"text": "Mute 24h", "callback_data": f"wm:{watch_id}"},
        {"text": "Pause", "callback_data": f"wp:{watch_id}"},
    ]


def _watch_keyboard(watch_id: str, watch: dict, kind: str = "change") -> dict:
    """Open the watch, plus what the message calls for: a paused watch is
    resumed, a reached goal needs nothing more, everything else can be
    muted or paused."""
    rows = [[{"text": "Open watch", "url": _watch_url(watch)}]]
    if kind == "paused_error":
        rows.insert(0, _action_row(watch_id, paused=True))
    elif kind != "condition":
        rows.append(_action_row(watch_id, paused=False))
    return {"inline_keyboard": rows}


@dataclass(frozen=True)
class Message:
    """One notification as a Telegram chat message: ``text`` in Telegram's
    HTML, ``plain`` the same without markup, ``keyboard`` its buttons."""

    text: str
    plain: str
    keyboard: dict


def send(chat_id, message: Message) -> dict:
    """One attempt to send a notification; returns Telegram's structured status.

    Delivery identity, retries and the unsubscribe/mute/connection checks
    live in the durable notification outbox (``notification_delivery``,
    ``notification_channels``).
    """
    status = telegram_notifier.send_bot_message(
        chat_id, message.text, reply_markup=message.keyboard, parse_mode="HTML",
    )
    # A rejected entity must never cost the user the message itself: resend
    # it as plain text if Telegram refuses the markup.
    if status.get("http_status") == 400 or status.get("error_code") == 400:
        logging.warning("Telegram notification rejected as HTML; retrying as plain text")
        status = telegram_notifier.send_bot_message(
            chat_id, message.plain, reply_markup=message.keyboard,
        )
    return status


def watch_message(watch_id: str, kind: str, watch: dict, result: dict) -> Message:
    """One Consensus Watch alert. Its plain text is measured on its own
    (``_notification_text``), so the question at the bottom survives there too."""
    return Message(
        text=_notification_text(kind, watch, result),
        plain=_notification_text(kind, watch, result, plain=True),
        keyboard=_watch_keyboard(watch_id, watch, kind),
    )


def _agent_watch_text(payload: dict, language: str) -> str:
    """One Agent Watch run as a chat message (agent_watches.turn_ended): the
    mail's lines in the reader's language, the finding first."""
    from app.core import i18n

    def say(text, **params):
        return html.escape(i18n.t(text, language, params or None), quote=False)

    outcome = payload.get("outcome") or "finding"
    summary = payload.get("summary") or ""
    once, note = bool(payload.get("once")), ""
    if once and outcome == "failed":
        from app.services.mailer import ONCE_UNRUN
        head, summary = say("Your planned task did not run"), payload.get("task") or ""
        note = say(ONCE_UNRUN.get(payload.get("reason"), ONCE_UNRUN["missed"]))
    elif once and outcome != "needs_you":
        head = say("You planned this for now")
    elif outcome == "needs_you":
        head = say("Your planned task needs you" if once else "Your Watch needs you")
        summary = summary or i18n.t("A reviewer stopped the run before a step. Open the chat to decide.", language)
    elif outcome == "done" and not summary:
        head = say("What you were waiting for happened")
        summary = payload.get("goal_reason") or i18n.t("The goal is met.", language)
    else:
        head = say("Your Watch found something")
    lines = [f"<b>{head}</b>", _escape(summary, limit=900)]
    evidence = str(payload.get("evidence_url") or "")
    if evidence.startswith(("https://", "http://")):
        host = (re.sub(r"^https?://(www\.)?", "", evidence).split("/", 1)[0]) or evidence
        lines.append(f"{say('Seen on')}: <a href=\"{html.escape(evidence)}\">{html.escape(host)}</a>")
    if payload.get("goal_met"):
        lines.append(say("The goal is met, so the Watch has ended."))
    elif payload.get("paused"):
        lines.append(say("The Watch is paused until you resume it."))
    if note:
        lines.append(note)
    elif payload.get("task"):
        lines.append(f"<i>{_escape(payload['task'], limit=300)}</i>")
    return "\n\n".join(lines)


def agent_watch_message(payload: dict, *, chat_url: str, language: str = "") -> Message:
    """An Agent Watch run's message. Link buttons only: the page it saw, its
    chat; nothing to call back."""
    from app.core import i18n
    rows = []
    evidence = str(payload.get("evidence_url") or "")
    if evidence.startswith(("https://", "http://")):
        rows.append([{"text": i18n.t("Open the page", language), "url": evidence}])
    rows.append([{"text": i18n.t("Open in consens.io" if payload.get("once") else "Open the chat in consens.io", language),
                  "url": chat_url}])
    text = _agent_watch_text(payload, language)
    return Message(text=text, plain=_strip_markup(text), keyboard={"inline_keyboard": rows})


def planned_message(*, said: str, computer: str, url: str, language: str = "") -> Message:
    """What a task on the user's own computer has to tell: the mail's words."""
    from app.core import i18n
    from app.services.mailer import PLANNED
    heading, about = PLANNED.get(said, PLANNED["done"])
    text = "\n\n".join((f"<b>{html.escape(i18n.t(heading, language), quote=False)}</b>",
                        _escape(i18n.t(about, language, {"computer": str(computer or "")[:80]}))))
    button = {"text": i18n.t("Open in consens.io", language), "url": url}
    return Message(text=text, plain=_strip_markup(text), keyboard={"inline_keyboard": [[button]]})


def send_test(uid: str, db=None) -> dict:
    db = db if db is not None else db_firestore
    snap = db.collection(CONNECTIONS_COLLECTION).document(uid).get()
    data = snap.to_dict() if snap.exists else None
    if not data or not data.get("enabled") or not data.get("chat_id"):
        raise watch_service.WatchError("telegram_not_linked", "Connect Telegram first.")
    result = telegram_notifier.send_bot_message(
        data["chat_id"],
        "consens.io is connected\n\nWatch alerts will arrive here.",
        reply_markup={"inline_keyboard": [[{"text": "Open Watches", "url": SITE_URL + "/app/watches"}]]},
    )
    if result.get("status") != "sent":
        raise watch_service.WatchError("telegram_delivery_failed", "Telegram test message could not be delivered.")
    return {"status": "sent"}


def mute_watch(uid: str, watch_id: str, *, now=None, db=None, accept_delivery=None) -> datetime:
    db = db if db is not None else db_firestore
    now = now or utcnow()
    ref = db.collection(watch_service.WATCHES_COLLECTION).document(watch_id)
    until = now + timedelta(hours=MUTE_HOURS)

    def mute(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        current = ref.get(transaction=tx).to_dict() or {}
        if current.get("owner_uid") != uid:
            raise watch_service.WatchError("not_found", "Watch not found.")
        if accept_delivery:
            accept_delivery(tx, current)
        tx.update(ref, {"telegram_muted_until": until})

    watch_service._run_transaction(db, mute)
    return until


def _answer_callback(callback_id: str, text: str = "") -> None:
    payload = {"callback_query_id": callback_id}
    if text:
        payload["text"] = text[:200]
    telegram_notifier.call_bot_api("answerCallbackQuery", payload)


# What the message itself says after a tap, as its last line: the
# confirmation sits where the tap was, not in a new message.
STATUS_PAUSED = "Paused. Resume it here or on consens.io any time."
STATUS_RESUMED = "Resumed. It looks again on its usual schedule."
_STATUS_LINES = (STATUS_PAUSED, STATUS_RESUMED)


def _utf16_len(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def _link_rows(message: dict) -> list:
    """The message's own link buttons (Open watch), kept on every edit."""
    keyboard = ((message.get("reply_markup") or {}).get("inline_keyboard")) or []
    return [row for row in keyboard if row and all("url" in button for button in row)]


def _edit_markup(message: dict, rows: list) -> dict:
    return telegram_notifier.call_bot_api("editMessageReplyMarkup", {
        "chat_id": str((message.get("chat") or {}).get("id")),
        "message_id": message.get("message_id"),
        "reply_markup": {"inline_keyboard": rows},
    })


def _edit_status(message: dict, status: str, rows: list) -> None:
    """Replace the message's status line and buttons; buttons only when the
    text cannot be rewritten (no text, too long, or Telegram refuses)."""
    text = str(message.get("text") or "")
    for line in _STATUS_LINES:
        if text.endswith("\n\n" + line):
            text = text[: -len(line) - 2]
    base = _utf16_len(text)
    entities = [
        entity for entity in message.get("entities") or []
        if isinstance(entity, dict)
        and int(entity.get("offset", 0)) + int(entity.get("length", 0)) <= base
    ]
    new_text = f"{text}\n\n{status}"
    first_word = status.split(" ", 1)[0]
    entities.append({"type": "bold", "offset": base + 2, "length": _utf16_len(first_word)})
    if text and len(new_text) <= 4_096:
        edited = telegram_notifier.call_bot_api("editMessageText", {
            "chat_id": str((message.get("chat") or {}).get("id")),
            "message_id": message.get("message_id"),
            "text": new_text,
            "entities": entities,
            "link_preview_options": {"is_disabled": True},
            "reply_markup": {"inline_keyboard": rows},
        })
        if edited.get("status") == "sent":
            return
    _edit_markup(message, rows)


def _watch_question(watch: dict, db) -> str:
    share = share_snapshots.get_share(str(watch.get("share_id") or ""), db=db) or {}
    return " ".join(str(share.get("question") or "").split())


class _AlreadyHandled(Exception):
    pass


def _handle_callback(callback: dict, db, update_id=None) -> None:
    callback_id = str(callback.get("id") or "")
    data = str(callback.get("data") or "")
    sender = callback.get("from") or {}
    message = callback.get("message") or {}
    chat = message.get("chat") or {}
    connection = _connection_by_chat(chat.get("id"), db=db)
    if not connection or str(connection.get("telegram_user_id")) != str(sender.get("id")):
        _answer_callback(callback_id, "This Telegram account is not connected to consens.io.")
        return
    uid = connection["uid"]
    action, separator, watch_id = data.partition(":")
    if not separator or not watch_id:
        _answer_callback(callback_id, "Unknown action.")
        return
    # No conversion through a float. Telegram supplies update_id on the wire,
    # and a callback query also has its own unique string id.
    delivery = callback.get("id") if update_id is None else update_id
    if type(delivery) not in (int, str) or not str(delivery):
        _answer_callback(callback_id, "Unknown action.")
        return
    source = "callback" if update_id is None else "update"
    receipt = db.collection(DELIVERIES_COLLECTION).document(_digest(f"telegram:{source}:{uid}\0{delivery}"))

    resume_from = None

    def accept_delivery(tx, current):
        # A concurrent replay retries this same transaction and sees the marker.
        if receipt.get(transaction=tx).exists:
            raise _AlreadyHandled
        linked = db.collection(CONNECTIONS_COLLECTION).document(uid).get(transaction=tx).to_dict()
        if linked != connection:
            raise watch_service.WatchError("disconnected", "This Telegram account is not connected to consens.io.")
        if resume_from and any(current.get(k) != resume_from.get(k) for k in ("status", "config_generation")):
            raise watch_service.WatchError("changed", "That did not work. Please try again on consens.io.")
        tx.set(receipt, {"uid": uid, "created_at": utcnow()})

    # Telegram answers taps on old messages it no longer shows without the
    # message; then a short reply stands in for the edit.
    editable = bool(message.get("message_id"))
    links = _link_rows(message)
    try:
        if action == "wm":
            mute_watch(uid, watch_id, db=db, accept_delivery=accept_delivery)
            _answer_callback(callback_id, "Telegram alerts muted for 24 hours.")
        elif action == "wp":
            _ref, watch = watch_service._owned_watch(uid, watch_id, db)
            confirm = [
                {"text": "Confirm pause", "callback_data": f"wpc:{watch_id}"},
                {"text": "Cancel", "callback_data": f"wx:{watch_id}"},
            ]
            if editable:
                _answer_callback(callback_id)
                _edit_markup(message, links + [confirm])
            else:
                _answer_callback(callback_id)
                question = _watch_question(watch, db)
                telegram_notifier.send_bot_message(
                    chat["id"],
                    "Pause this watch?" + (f"\n\n{question[:900]}" if question else ""),
                    reply_markup={"inline_keyboard": [confirm]},
                )
        elif action == "wpc":
            watch_service.pause_watch(uid, watch_id, db=db, accept_delivery=accept_delivery)
            _answer_callback(callback_id, "Watch paused.")
            if editable:
                _edit_status(message, STATUS_PAUSED, links + [_action_row(watch_id, paused=True)])
        elif action == "wx":
            _answer_callback(callback_id)
            if editable:
                _edit_markup(message, links + [_action_row(watch_id, paused=False)])
        elif action == "wr":
            from app.core import config as cfg
            if cfg.consensus_watches_archived():
                # Consensus Watches are archived: a Watch runs the Agent.
                _answer_callback(callback_id, "This Watch is archived")
                return
            _ref, resume_from = watch_service._owned_watch(uid, watch_id, db)
            watch_service.update_watch(uid, watch_id, {"status": "active"}, get_user_tier(uid),
                                       db=db, accept_delivery=accept_delivery)
            _answer_callback(callback_id, "Watch resumed.")
            if editable:
                _edit_status(message, STATUS_RESUMED, links + [_action_row(watch_id, paused=False)])
        else:
            _answer_callback(callback_id, "Unknown action.")
    except _AlreadyHandled:
        _answer_callback(callback_id)
    except watch_service.WatchError as exc:
        _answer_callback(callback_id, {
            "limit_reached": "No free watch slot. Pause another watch on consens.io first.",
            "goal_reached": "This watch reached its goal. Set a new goal on consens.io to watch on.",
        }.get(exc.code, exc.message))
    except Exception as exc:
        # The tap must never hang on a spinner (e.g. the tier lookup failed).
        logging.warning("Telegram watch action failed category=%s", safe_exception(exc))
        _answer_callback(callback_id, "That did not work. Please try again on consens.io.")


def handle_update(update: dict, db=None) -> None:
    db = db if db is not None else db_firestore
    callback = update.get("callback_query")
    if isinstance(callback, dict):
        _handle_callback(callback, db, update.get("update_id"))
        return
    message = update.get("message") or {}
    text = str(message.get("text") or "").strip()
    if not text.startswith("/start"):
        return
    parts = text.split(maxsplit=1)
    if len(parts) != 2 or not parts[1].strip():
        telegram_notifier.send_bot_message(
            (message.get("chat") or {}).get("id"),
            "To connect this bot, open Watches on consens.io and choose "
            "Connect Telegram under Delivery.",
            reply_markup={"inline_keyboard": [[{"text": "Open Watches", "url": SITE_URL + "/app/watches"}]]},
        )
        return
    try:
        connection = consume_link(
            parts[1].strip(), message.get("chat") or {}, message.get("from") or {}, db=db,
        )
    except watch_service.WatchError as exc:
        telegram_notifier.send_bot_message((message.get("chat") or {}).get("id"), f"Unable to connect: {exc.message}")
        return
    name = connection.get("telegram_first_name") or "there"
    telegram_notifier.send_bot_message(
        (message.get("chat") or {}).get("id"),
        f"Telegram connected\n\nHi {name}. You can now turn on Telegram for any watch.",
        reply_markup={"inline_keyboard": [[{"text": "Open Watches", "url": SITE_URL + "/app/watches"}]]},
    )
