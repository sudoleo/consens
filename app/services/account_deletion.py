"""Persistent, idempotent and retryable full-account deletion jobs."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from firebase_admin import auth, firestore

from app.core.background_tasks import task_succeeded
from app.core.observability import safe_exception
from app.core.security import invalidate_auth_tombstone_cache
from app.services import (
    account_changes,
    account_tier,
    apple_sign_in,
    connect_devices,
    follow_challenges,
    memory_connections,
    notification_outbox,
    ops_tokens,
    persistence_guard,
    push,
    share_snapshots,
    sign_in_links,
    topics,
    user_memory,
    watch_service,
)
from app.services.agent_run_memory import agent_run_memory
from app.services.api_account_cleanup import FirestoreApiAccountCleanup
from app.services.chat_store import ChatStore
from app.services.connect_hub import hub
from app.services.connect_review import connect_reviews
from app.services.push_devices import FirestorePushDevices


ACCOUNT_DELETION_JOBS_COLLECTION = "account_deletion_jobs"
# Retries of a deletion that failed inline, and the 2-hour tombstones'
# end; two queries a look, reads even when empty.
ACCOUNT_DELETION_RETRY_INTERVAL_SECONDS = 15 * 60
AUTH_TOMBSTONE_RETENTION = timedelta(hours=2)


class AccountDeletionError(Exception):
    pass


def _where_equal(collection, field: str, value):
    try:
        from google.cloud.firestore_v1.base_query import FieldFilter

        return collection.where(filter=FieldFilter(field, "==", value))
    except (ImportError, TypeError):
        return collection.where(field, "==", value)


class FirestoreAccountDeletion:
    """Coordinates every personal-data area behind one durable tombstone."""

    def __init__(self, db):
        self._db = db
        self._api_cleanup = FirestoreApiAccountCleanup(db)

    def start(self, uid: str, *, email: str = "", apple: dict | None = None) -> dict:
        uid = self._validate_uid(uid)
        now = datetime.now(timezone.utc)
        ref = self._job_ref(uid)
        snap = ref.get()
        existing = snap.to_dict() if snap.exists else {}
        if existing.get("status") == "completed":
            invalidate_auth_tombstone_cache(uid, blocked=True)
            user_memory.invalidate_profile_snapshots(uid)
            return existing
        payload = {
            "schema_version": 1,
            "uid": uid,
            "status": "pending",
            "cleanup_pending": True,
            "tombstone_expires_at": now + AUTH_TOMBSTONE_RETENTION,
            "updated_at": now,
        }
        if not existing:
            payload["created_at"] = now
            payload["completed_areas"] = {}
        normalized_email = str(email or "").strip().lower()
        if normalized_email:
            payload["email"] = normalized_email
        if apple:
            payload["apple_grant"] = apple
        ref.set(payload, merge=True)
        invalidate_auth_tombstone_cache(uid, blocked=True)
        # A recently checked line can vouch for the account without a read.
        # Revoke it as soon as the job is durable, even if cleanup never starts.
        try:
            hub.drop_account(uid, "revoked")
        except Exception as exc:
            # The job already exists. Its device area repeats the callbacks.
            logging.error("Connect revocation failed category=%s", safe_exception(exc))
        push.forget(uid)
        account_changes.changes.close(uid)
        agent_run_memory.forget(uid)
        user_memory.invalidate_profile_snapshots(uid)
        return {**existing, **payload}

    def cleanup_uid(self, uid: str) -> list[str]:
        uid = self._validate_uid(uid)
        user_memory.invalidate_profile_snapshots(uid)
        ref = self._job_ref(uid)
        snap = ref.get()
        if not snap.exists:
            raise AccountDeletionError("Account deletion job does not exist")
        job = snap.to_dict() or {}
        if job.get("status") == "completed":
            return []
        completed = job.get("completed_areas")
        completed = dict(completed) if isinstance(completed, dict) else {}
        email = str(job.get("email") or "").strip().lower()
        errors: list[str] = []

        areas = (
            # First: the person has just confirmed at Apple, and a browser's token
            # is good for an hour only.
            ("apple_sign_in", lambda: apple_sign_in.revoke(job.get("apple_grant"))),
            ("api_access", lambda: self._delete_api_access(uid)),
            # Tokens through which other AI tools read memory (routers/mcp.py).
            ("memory_connections", lambda: self._delete_memory_connections(uid)),
            # The user's computers (routers/connect.py): tokens, codes, open lines.
            ("connect_devices", lambda: self._delete_connect_devices(uid)),
            # Browsers and phones that get its notifications (services/push.py).
            ("push_devices", lambda: self._delete_push_devices(uid)),
            # Tokens with which an admin's iPhone widget reads the ops snapshot.
            ("ops_tokens", lambda: self._delete_ops_tokens(uid)),
            # The account's workspace VM (agent_workspace.py): every chat's
            # folder, the browser and the sign-ins in it, before its record.
            ("agent_workspace", lambda: self._delete_agent_workspace(uid)),
            ("user_subcollections", lambda: self._delete_user_subcollections(uid)),
            ("chats", lambda: ChatStore(self._db).delete_all_chats(uid)),
            ("waitlist_feedback", lambda: self._delete_uid_queries(uid)),
            # Admin tier changes name the account and may carry a free-text note.
            ("tier_audit", lambda: account_tier.delete_account_audit(uid, db=self._db)),
            ("owned_shares", lambda: self._delete_owned_shares(uid)),
            ("pending_results", lambda: self._delete_query("pending_results", "owner_uid", uid)),
            ("answer_receipts", lambda: self._delete_query("answer_receipts", "owner_uid", uid)),
            ("orphan_watches", lambda: self._delete_orphan_watches(uid)),
            # Watches that run the Agent (agent_watches.py) carry their task text.
            ("agent_watches", lambda: self._delete_agent_watches(uid)),
            ("watch_indexes", lambda: self._delete_watch_indexes(uid)),
            ("watch_brief", lambda: self._db.collection("watch_briefs").document(uid).delete()),
            # When the daily memory review is due (memory_review.py): times only.
            ("memory_review", lambda: self._db.collection("memory_reviews").document(uid).delete()),
            # Pending notifications carry the owner's question/summary text.
            ("notification_outbox", lambda: self._delete_notification_outbox(uid)),
            ("persistence_guards", lambda: self._delete_persistence_guards(uid, email)),
            # Open sign-in links name the account.
            ("sign_in_links", lambda: self._delete_sign_in_links(uid)),
            ("email_follows", lambda: self._delete_email_follows(email)),
            ("profile", lambda: self._db.collection("users").document(uid).delete()),
            ("firebase_auth", lambda: self._delete_auth_user(uid)),
        )
        for name, operation in areas:
            if completed.get(name) is True:
                continue
            try:
                operation()
                completed[name] = True
                ref.set(
                    {
                        "completed_areas": completed,
                        "last_completed_area": name,
                        "updated_at": datetime.now(timezone.utc),
                    },
                    merge=True,
                )
            except Exception as exc:
                logging.error(
                    "Account deletion area %s failed category=%s",
                    name,
                    safe_exception(exc),
                )
                errors.append(name)

        now = datetime.now(timezone.utc)
        if errors:
            ref.set(
                {
                    "status": "pending",
                    "cleanup_pending": True,
                    "cleanup_errors": errors,
                    "last_attempt_at": now,
                    "updated_at": now,
                },
                merge=True,
            )
            return errors

        # The pending job still blocks access. A crash here must leave the
        # maintenance loop a job to resume, even after the last area succeeded.
        self._api_cleanup.clear_completed_block(uid)
        # The minimal UID tombstone remains for longer than a Firebase ID token,
        # but the email needed for follower cleanup is removed immediately.
        ref.set(
            {
                "status": "completed",
                "cleanup_pending": False,
                "cleanup_errors": [],
                "email": firestore.DELETE_FIELD,
                "apple_grant": firestore.DELETE_FIELD,
                "completed_at": now,
                "tombstone_expires_at": now + AUTH_TOMBSTONE_RETENTION,
                "updated_at": now,
            },
            merge=True,
        )
        invalidate_auth_tombstone_cache(uid, blocked=True)
        return []

    def retry_pending(self) -> int:
        completed = 0
        query = _where_equal(
            self._db.collection(ACCOUNT_DELETION_JOBS_COLLECTION),
            "status",
            "pending",
        )
        for snap in query.stream():
            try:
                if not self.cleanup_uid(snap.id):
                    completed += 1
            except Exception as exc:
                logging.error(
                    "Account deletion retry failed category=%s",
                    safe_exception(exc),
                )
        self.delete_expired_tombstones()
        return completed

    def delete_expired_tombstones(self) -> int:
        now = datetime.now(timezone.utc)
        deleted = 0
        query = _where_equal(
            self._db.collection(ACCOUNT_DELETION_JOBS_COLLECTION),
            "status",
            "completed",
        )
        for snap in query.stream():
            data = snap.to_dict() or {}
            expires_at = data.get("tombstone_expires_at")
            if isinstance(expires_at, datetime) and expires_at.tzinfo is not None:
                if expires_at.astimezone(timezone.utc) <= now:
                    snap.reference.delete()
                    invalidate_auth_tombstone_cache(snap.id, blocked=False)
                    deleted += 1
        return deleted

    async def retry_loop(self) -> None:
        while True:
            completed = await asyncio.to_thread(self.retry_pending)
            task_succeeded("full-account-deletion-cleanup", completed=completed)
            await asyncio.sleep(ACCOUNT_DELETION_RETRY_INTERVAL_SECONDS)

    def _delete_api_access(self, uid: str) -> None:
        self._api_cleanup.block(uid)
        errors = self._api_cleanup.cleanup_uid(uid)
        if errors:
            raise AccountDeletionError("API cleanup failed: " + ", ".join(errors))

    def _delete_memory_connections(self, uid: str) -> None:
        memory_connections.delete_for_account(self._db, uid)

    def _delete_connect_devices(self, uid: str) -> None:
        hub.drop_account(uid, "revoked")
        connect_reviews.drop_account(uid)
        connect_devices.delete_for_account(self._db, uid)

    def _delete_push_devices(self, uid: str) -> None:
        push.forget(uid)
        FirestorePushDevices(self._db).delete_account(uid)

    def _delete_ops_tokens(self, uid: str) -> None:
        ops_tokens.delete_for_account(self._db, uid)

    def _delete_agent_workspace(self, uid: str) -> None:
        from app.services import agent_workspace
        agent_workspace.delete_for_account(self._db, uid)

    def _delete_user_subcollections(self, uid: str) -> None:
        user_ref = self._db.collection("users").document(uid)
        # Revoke Google grants at Google before the sealed tokens are gone;
        # otherwise the refresh tokens would stay valid for a deleted user.
        from app.services.google_connections import GoogleConnections
        GoogleConnections(self._db).revoke_all(uid)
        from app.services.mcp_connections import Connections
        Connections(self._db, uid).revoke_all()
        for name in ("bookmarks", "counters", "memory", "settings", "usage_days", "usage_runs", "llm_calls",
                     "mcp_connections", "mcp_oauth_states", "google_connections", "google_oauth_states", "google_write_intents",
                     "github_connections", "github_oauth_states"):
            for snap in user_ref.collection(name).stream():
                snap.reference.delete()

    def _delete_watch_indexes(self, uid: str) -> None:
        user_ref = self._db.collection("users").document(uid)
        for name in ("watch_state", "watch_uniques"):
            for snap in user_ref.collection(name).stream():
                snap.reference.delete()

    def _delete_agent_watches(self, uid: str) -> None:
        from app.services import agent_watches
        agent_watches.delete_for_account(self._db, uid)

    def _delete_orphan_watches(self, uid: str) -> None:
        watch_service.delete_watches_for_owner(uid, db=self._db)

    def _delete_notification_outbox(self, uid: str) -> None:
        # Owner-scoped outbox items carry question and summary text. Delivery
        # attempts are fenced by the same tombstone, so none can recreate one.
        self._delete_query(notification_outbox.OUTBOX_COLLECTION, "uid", uid)

    def _delete_persistence_guards(self, uid: str, email: str) -> None:
        persistence_guard.delete_owner_data(uid, db=self._db)
        follow_challenges.delete_for_email(email, db=self._db)

    def _delete_sign_in_links(self, uid: str) -> None:
        sign_in_links.forget_account(uid, db=self._db)

    def _delete_uid_queries(self, uid: str) -> None:
        for name in ("pro_waitlist", "feedback"):
            self._delete_query(name, "uid", uid)

    def _delete_owned_shares(self, uid: str) -> None:
        docs = list(
            _where_equal(self._db.collection("shares"), "owner_uid", uid).stream()
        )
        for snap in docs:
            try:
                share_snapshots.hard_delete_share(
                    snap.id, db=self._db, allow_account_deletion=True
                )
            except share_snapshots.ShareError as exc:
                if exc.code != "not_found":
                    raise

    def _delete_email_follows(self, email: str) -> None:
        if not email:
            return
        self._delete_query("watch_followers", "email", email)
        topic_followers = list(
            _where_equal(self._db.collection("topic_followers"), "email", email).stream()
        )
        for follower in topic_followers:
            # Delete the follower first. A concurrent delivery transaction that
            # already read it must then retry, see it missing and decline to
            # recreate delivery state before this sweep runs.
            topics.delete_follower_and_deliveries(follower.id, db=self._db)

    def _delete_query(self, collection: str, field: str, value) -> None:
        query = _where_equal(self._db.collection(collection), field, value)
        for snap in query.stream():
            snap.reference.delete()

    @staticmethod
    def _delete_auth_user(uid: str) -> None:
        try:
            auth.revoke_refresh_tokens(uid)
            auth.delete_user(uid)
        except auth.UserNotFoundError:
            return

    def _job_ref(self, uid: str):
        return self._db.collection(ACCOUNT_DELETION_JOBS_COLLECTION).document(uid)

    @staticmethod
    def _validate_uid(uid: str) -> str:
        normalized = str(uid or "").strip()
        if not normalized:
            raise AccountDeletionError("uid must not be empty")
        return normalized
