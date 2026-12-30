"""Private chat files: object bytes + transactional owner-bound metadata.

No public URLs or user-controlled storage paths. All entry points recheck the
active chat. The local adapter is for explicit test/development use only.
"""
from __future__ import annotations
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import logging
import os
from pathlib import Path
import re
import threading
from uuid import uuid4

from google.api_core.exceptions import NotFound
from pydantic import BaseModel, ConfigDict, Field

from app.core.observability import safe_exception
from app.services import agent_file_extract, persistence_guard
from app.services.chat_store import ChatStore, ChatNotFound
from app.services.llm.attachments import MAX_ATTACHMENTS, parse_attachments
from app.services.agent_tools import ReadOnlyTool
from app.services.agent_tokens import pdf_visual_tokens

logger = logging.getLogger(__name__)

MAX_FILES = 100
MAX_STORAGE_BYTES = 100 * 1024 * 1024
# Stored uploads per account and tier: (files, bytes). Every tier may upload;
# Free keeps fewer. Only what the user put there counts towards it
# (UPLOAD_KINDS, the quota's ``uploads`` and ``upload_bytes``): what the agent
# makes or fetches (pictures, documents, files of its workspace, mail
# attachments) counts towards the store's own limit above alone, or an
# account whose agent showed 25 pictures could upload nothing.
UPLOAD_QUOTAS = {
    "free": (25, 25 * 1024 * 1024),
    "plus": (MAX_FILES, MAX_STORAGE_BYTES),
    "pro": (MAX_FILES, MAX_STORAGE_BYTES),
}
UPLOAD_KINDS = frozenset({"upload", "drive_file"})
RETENTION_DAYS = 30
ID_PATTERN = r"^[a-f0-9]{32}$"
# What the file tools need to say beyond their descriptions.
AUDIT_UNTRUSTED = ("The file tools read the attached files; a part they could not read (an image, a page) is "
                   "named in their result.")


def _require_room(count, size, max_files, max_bytes):
    """FileUnavailable where one more file, ``size`` bytes with all there is, does not fit."""
    if count >= max_files or size > max_bytes:
        raise FileUnavailable(f"File storage limit reached ({max_files} files or "
                              f"{max_bytes // (1024 * 1024)} MB). Delete old files before uploading more.")


def _quota(usage, uploads, files, size):
    """The account's file quota after ``files`` more files of ``size`` bytes
    in all, ``uploads`` of them the user's own (UPLOAD_KINDS)."""
    after = lambda field, change: max(0, usage.get(field, 0) + change)  # noqa: E731
    return {"count": after("count", files), "bytes": after("bytes", size),
            "uploads": after("uploads", uploads), "upload_bytes": after("upload_bytes", size * abs(uploads))}


class FileUnavailable(ValueError):
    pass


class StorageNotConfigured(FileUnavailable):
    """No private object store exists here, so no object bytes can exist either."""


def _is_hosted() -> bool:
    # Same host detection as security._is_production, without initializing auth.
    # Render sets RENDER_SERVICE_NAME on every deploy.
    return bool(os.getenv("RENDER_SERVICE_NAME")) or (
        os.getenv("ENVIRONMENT", "").strip().lower() in {"production", "prod"})


def _automatic_local_dir() -> str:
    """Zero-setup storage for a developer machine, never for a deploy or a test.

    A hosted deploy must use the private bucket (or fail closed), and tests pass
    their own temporary directory. Everything else is a local checkout, which gets
    a private folder outside the repository so uploads can never be committed.
    """
    if os.getenv("AGENT_FILES_BUCKET") or _is_hosted():
        return ""
    if any(os.getenv(key) == "1" for key in ("UNIT_TEST_MODE", "E2E_TEST_MODE")):
        return ""
    base = os.getenv("LOCALAPPDATA") or os.path.join(Path.home(), ".local", "share")
    return str(Path(base) / "consens" / "agent-files")


def _local_dir() -> str:
    return os.getenv("AGENT_FILES_LOCAL_DIR", "") or _automatic_local_dir()


def storage_configured() -> bool:
    return bool(os.getenv("AGENT_FILES_BUCKET") or _local_dir())


PDF_CONTEXT_HEADROOM = 32_000


def _storage_client():
    """Bucket client with the backend's own identity.

    A deploy has no application-default credentials, only the Firebase Admin
    key file, so ``storage.Client()`` alone finds no credentials there. An
    explicit GOOGLE_APPLICATION_CREDENTIALS still wins.
    """
    from google.cloud import storage
    from app.core.security import FIREBASE_ADMIN_KEY_FILE
    if not os.getenv("GOOGLE_APPLICATION_CREDENTIALS") and Path(FIREBASE_ADMIN_KEY_FILE).is_file():
        return storage.Client.from_service_account_json(FIREBASE_ADMIN_KEY_FILE)
    return storage.Client()


class PrivateObjects:
    def __init__(self):
        explicit = os.getenv("AGENT_FILES_LOCAL_DIR", "")
        self.local = _local_dir()
        if self.local:
            if explicit and not any(os.getenv(key) == "1" for key in ("UNIT_TEST_MODE", "E2E_TEST_MODE", "AGENT_FILES_DEVELOPMENT")):
                raise StorageNotConfigured("Local file storage requires explicit development mode.")
            self.root = Path(self.local).resolve()
            self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        else:
            bucket = os.getenv("AGENT_FILES_BUCKET", "")
            if not bucket:
                raise StorageNotConfigured("Private file storage is not configured.")
            self.bucket = _storage_client().bucket(bucket)

    def put(self, key, raw, mime):
        if self.local:
            path = self.root / key
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with path.open("xb") as output:
                output.write(raw)
            path.chmod(0o600)
        else:
            self.bucket.blob(key).upload_from_string(raw, content_type=mime, if_generation_match=0, timeout=20, retry=None)

    def get(self, key):
        try:
            if self.local:
                return (self.root / key).read_bytes()
            return self.bucket.blob(key).download_as_bytes(timeout=20, retry=None)
        except (FileNotFoundError, NotFound):
            raise FileUnavailable("The file has expired or is no longer available.") from None

    def delete(self, key):
        try:
            if self.local:
                (self.root / key).unlink(missing_ok=True)
            else:
                self.bucket.blob(key).delete(timeout=20, retry=None)
        except NotFound:
            pass


_SHARED_OBJECTS = {}
_SHARED_OBJECTS_LOCK = threading.Lock()


def shared_objects():
    """This process's private object store, one per configuration.

    A bucket client signs in to Google and opens its connection with its
    first call. One per message made every message with a file wait for that
    before its first step, and every upload before it was stored (the first
    download on a new client took 1.2 s against the bucket, 45 ms on one in
    use). Raises StorageNotConfigured where none is configured, every time:
    nothing is kept then."""
    key = (os.getenv("AGENT_FILES_BUCKET", ""), _local_dir())
    with _SHARED_OBJECTS_LOCK:
        if key not in _SHARED_OBJECTS:
            _SHARED_OBJECTS[key] = PrivateObjects()
        return _SHARED_OBJECTS[key]


def extract_isolated(raw, mime):
    # Shared with regular consensus attachments (llm.attachments), so both
    # paths parse untrusted files under the same process/CPU/memory budget.
    return agent_file_extract.run_isolated(raw, mime)


# Images uploaded before 2026-10-05 carry this note as a "warning"; it was
# never a reading limitation (see agent_file_extract), so it is not shown.
LEGACY_IMAGE_NOTE = "Visual content is sent only to models with declared image support"


# Larger PDFs never go to a model as a file (FileContext.messages).
NATIVE_PDF_MAX_BYTES = 2 * 1024 * 1024


def _reads_visually(data):
    """A PDF without any text layer goes to the model as the PDF itself."""
    return data.get("mime") == "application/pdf" and not data.get("parts") and data.get("size", 0) <= NATIVE_PDF_MAX_BYTES


def _warning(data, warning, *, for_model):
    """``warning`` as shown, or None when it is no reading limitation."""
    text = str(warning)
    if text.startswith(LEGACY_IMAGE_NOTE):
        return None
    if text == agent_file_extract.WORD_LIMITS_NOTE and not for_model:
        return None
    pages = agent_file_extract.scanned_pages(text)
    if pages is not None:
        # The model reads a fully scanned PDF from the file itself (a one-page
        # scan was described correctly under "couldn't be read").
        return None if _reads_visually(data) else agent_file_extract.scanned_pages_warning(pages)
    return text


# A file's preview (an Office file's PDF, agent_vm_tools._office_preview) is a second
# object beside it, named after it.
PREVIEW_SUFFIX = ".preview"


def preview_key(data):
    return data["object_key"] + PREVIEW_SUFFIX


# Pictures the app draws with an answer (agent-workspace.js PICTURE_MIMES).
SIZED_MIMES = frozenset({"image/png", "image/jpeg", "image/webp", "image/gif"})
# EXIF orientations that turn a picture on its side: width and height swap.
_SIDEWAYS = frozenset({5, 6, 7, 8})


def picture_size(raw, mime):
    """``(width, height)`` of a picture as the browser draws it (upright, as
    the preview is, agent_web_images.encode), or None. The app keeps a place
    of exactly that shape until the picture arrives (else the pictures in an
    answer jump from a 16:10 field to their own size). Only the header is
    read, nothing is decoded."""
    if mime not in SIZED_MIMES:
        return None
    from PIL import Image
    try:
        with Image.open(io.BytesIO(raw), formats=("PNG", "JPEG", "WEBP", "GIF")) as image:
            width, height = image.size
            sideways = image.getexif().get(0x0112) in _SIDEWAYS
    except Exception:
        return None
    if width < 1 or height < 1:
        return None
    return (height, width) if sideways else (width, height)


def public_file(data, *, for_model=False):
    """File metadata for the browser, or with ``for_model`` for a model's tool result."""
    file = {key: data[key] for key in ("id", "name", "title", "mime", "size", "sha256", "status", "warnings",
        "created_at", "expires_at", "kind", "document_id", "version", "parent_version", "turn_id", "source_file_ids",
        "origin", "origin_subject", "origin_from") if key in data}
    # That it can be previewed, as what: never where it lies.
    if isinstance(data.get("preview"), dict) and not for_model:
        file["preview"] = {"mime": data["preview"].get("mime", ""), "size": data["preview"].get("size", 0)}
    # A picture's size, for the place the app keeps for it (picture_size,
    # app/core/svg.py), an SVG the app draws as a picture from its bytes and
    # an HTML file it runs as a page (agent_vm_tools.share).
    if not for_model:
        file.update({key: data[key] for key in ("width", "height") if isinstance(data.get(key), int)})
        if data.get("picture") == "svg":
            file["picture"] = "svg"
        if data.get("page") == "html":
            file["page"] = "html"
    if file.get("warnings"):
        warnings = [_warning(data, w, for_model=for_model) for w in file["warnings"]]
        file["warnings"] = [w for w in warnings if w]
        if not file["warnings"] and file.get("status") == "partial":
            file["status"] = "ready"
    return file


class AgentFiles:
    def __init__(self, db, objects=None):
        self.db, self.chats = db, ChatStore(db)
        self._objects = objects

    @property
    def objects(self):
        if self._objects is None:
            self._objects = shared_objects()
        return self._objects

    def ref(self, uid, chat_id, file_id):
        if not re.fullmatch(ID_PATTERN, file_id):
            raise FileUnavailable("Invalid file identifier.")
        return self.chats._chat_ref(uid, chat_id).collection("files").document(file_id)

    def guard(self, uid, chat_id, tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=tx)
        chat = self.chats._chat_ref(uid, chat_id).get(transaction=tx)
        if not chat.exists or (chat.to_dict() or {}).get("status") != "active" or (chat.to_dict() or {}).get("execution_mode") != "agent":
            raise ChatNotFound("Chat not found")

    def quota_ref(self, uid):
        return self.db.collection("users").document(uid).collection("chat_state").document("file_quota")

    def require_room(self, uid, size):
        """FileUnavailable where the account's store does not take ``size`` more
        bytes, for a caller who pays for the file before there is one to save."""
        self.objects
        usage = self.quota_ref(uid).get().to_dict() or {}
        _require_room(usage.get("count", 0), usage.get("bytes", 0) + size, MAX_FILES, MAX_STORAGE_BYTES)

    def upload(self, uid, chat_id, item, *, cancellation=None, extra=None, limits=None, file_id=None):
        """``file_id``: the file keeps the id it has where it comes from (carried_chats.py)."""
        self.chats.get_chat(uid, chat_id)
        self.objects
        parsed = parse_attachments({"attachments": [item]}, attachments_allowed=True)[0]
        extraction = extract_isolated(parsed["raw"], parsed["mime"])
        if extraction["status"] == "failed":
            raise FileUnavailable(extraction["warnings"][0])
        return self.save(uid, chat_id, raw=parsed["raw"], name=parsed["name"], mime=parsed["mime"],
                         extraction=extraction, cancellation=cancellation, extra=extra, limits=limits, file_id=file_id)

    def save(self, uid, chat_id, *, raw, name, mime, extraction, extra=None, cancellation=None, limits=None,
             preview=None, file_id=None):
        """Store a file. ``preview``: the PDF the app shows it by (an Office
        file shared from the workspace), kept beside it and counted in the
        account's storage with it."""
        if not raw or len(raw) > 5 * 1024 * 1024:
            raise FileUnavailable("Files must be between 1 byte and 5 MB.")
        if cancellation:
            cancellation.raise_if_cancelled()
        # Resolve the object store before any metadata or quota exists, so a
        # missing bucket can never leave an orphaned "processing" record.
        self.objects
        file_id = file_id or uuid4().hex
        ref, quota = self.ref(uid, chat_id, file_id), self.quota_ref(uid)
        now = datetime.now(timezone.utc)
        # Key contains only server-derived hashes/IDs; names never become paths.
        key = f"agent-files/{hashlib.sha256(uid.encode()).hexdigest()}/{chat_id}/{file_id}"
        data = {"id": file_id, "name": re.sub(r"[\x00-\x1f/\\]", "_", name)[:200], "mime": mime,
            "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "object_key": key,
            "status": "processing", "processing_until": (now + timedelta(minutes=20)).isoformat(), "created_at": now.isoformat(), "expires_at": (now + timedelta(days=RETENTION_DAYS)).isoformat(),
            "warnings": extraction["warnings"], "parts": extraction["parts"], "kind": "upload", **(extra or {})}
        drawn = picture_size(raw, mime)
        if drawn:
            data["width"], data["height"] = drawn
        if preview:
            data["preview"] = {"mime": "application/pdf", "size": len(preview),
                               "sha256": hashlib.sha256(preview).hexdigest()}
        stored = len(raw) + (len(preview) if preview else 0)
        uploaded = data["kind"] in UPLOAD_KINDS
        def reserve(tx):
            nonlocal preview, stored
            self.guard(uid, chat_id, tx)
            usage = quota.get(transaction=tx).to_dict() or {}
            if preview and usage.get("bytes", 0) + stored > MAX_STORAGE_BYTES:
                # The preview only shows the file: one that still fits goes without.
                preview, stored = None, len(raw)
                data.pop("preview", None)
            held = [(usage.get("count", 0), usage.get("bytes", 0), (MAX_FILES, MAX_STORAGE_BYTES))]
            if uploaded and limits:
                held.append((usage.get("uploads", 0), usage.get("upload_bytes", 0), limits))
            for count, size, (max_files, max_bytes) in held:
                _require_room(count, size + stored, max_files, max_bytes)
            tx.set(ref, data)
            tx.set(quota, _quota(usage, 1 if uploaded else 0, 1, stored))
        self.chats._transaction(reserve)
        try:
            self.objects.put(key, raw, mime)
            if preview:
                self.objects.put(preview_key(data), preview, "application/pdf")
            if cancellation:
                cancellation.raise_if_cancelled()
            def finish(tx):
                self.guard(uid, chat_id, tx)
                current = ref.get(transaction=tx)
                if not current.exists or (current.to_dict() or {}).get("status") != "processing":
                    raise FileUnavailable("Upload was cancelled or deleted.")
                from firebase_admin import firestore
                tx.update(ref, {"status": extraction["status"], "processing_until": firestore.DELETE_FIELD})
            self.chats._transaction(finish)
        except BaseException:
            # Best effort only: the original error must surface, and a record
            # left in "deleting" is retried by cleanup_expired_files.
            try:
                self.delete(uid, chat_id, file_id, cleanup=True, object_key=key, preview=bool(preview))
            except Exception as cleanup_error:
                logger.warning("agent_file_upload_cleanup_failed category=%s", safe_exception(cleanup_error))
            raise
        return public_file({**data, "status": extraction["status"]})

    def list(self, uid, chat_id, *, checked=False):
        """Files of one chat, oldest first, with document titles for grouping.
        ``checked``: the caller sees the chat live itself (the Agent route,
        whose turn's creation checks it)."""
        if not checked:
            self.chats.get_chat(uid, chat_id)
        chat = self.chats._chat_ref(uid, chat_id)
        records = [s.to_dict() for s in chat.collection("files").limit(MAX_FILES + 1).stream()]
        # Versions saved before titles were stored on file records fall back to
        # their manifest: one read per such document, never per file.
        legacy = sorted({r["document_id"] for r in records
                         if r.get("kind") == "document" and r.get("document_id") and not r.get("title")})
        titles = {}
        for document_id in legacy:
            title = (chat.collection("documents").document(document_id).get().to_dict() or {}).get("title")
            if title:
                titles[document_id] = title
        # Firestore streams in document-ID order (random hex), so sort here;
        # at most MAX_FILES + 1 records exist per chat.
        records.sort(key=lambda r: (r.get("created_at") or "", r.get("id") or ""))
        return [public_file({**r, "title": titles[r["document_id"]]} if r.get("document_id") in titles else r)
                for r in records]

    def get(self, uid, chat_id, file_id):
        self.chats.get_chat(uid, chat_id)
        data = self.ref(uid, chat_id, file_id).get().to_dict()
        if not data or data.get("status") not in {"ready", "partial"}:
            raise FileUnavailable("File is unavailable or still processing.")
        if data["expires_at"] <= datetime.now(timezone.utc).isoformat():
            raise FileUnavailable("This file expired. Upload it again to use its contents.")
        return data

    def download(self, uid, chat_id, file_id, data=None):
        """``(metadata, bytes)``; ``data``: the metadata the caller just read
        with get, so a preview reads them once."""
        data = data or self.get(uid, chat_id, file_id)
        raw = self.objects.get(data["object_key"])
        if hashlib.sha256(raw).hexdigest() != data["sha256"]:
            raise FileUnavailable("File integrity check failed.")
        self.get(uid, chat_id, file_id)  # Recheck after I/O, including concurrent deletion.
        return data, raw

    def download_preview(self, uid, chat_id, file_id, data=None):
        """``(metadata, bytes)`` of the file's preview; FileUnavailable when it has none."""
        data = data or self.get(uid, chat_id, file_id)
        preview = data.get("preview")
        if not isinstance(preview, dict):
            raise FileUnavailable("This file has no preview.")
        raw = self.objects.get(preview_key(data))
        if hashlib.sha256(raw).hexdigest() != preview.get("sha256"):
            raise FileUnavailable("File integrity check failed.")
        self.get(uid, chat_id, file_id)
        return data, raw

    def _delete_object(self, key):
        try:
            objects = self.objects
        except StorageNotConfigured:
            return  # Nothing can have been stored without an object store.
        objects.delete(key)

    def delete(self, uid, chat_id, file_id, *, cleanup=False, object_key=None, preview=False):
        ref, quota = self.ref(uid, chat_id, file_id), self.quota_ref(uid)
        def mark(tx):
            if not cleanup:
                self.guard(uid, chat_id, tx)
            data = ref.get(transaction=tx).to_dict()
            if data:
                tx.update(ref, {"status": "deleting", "processing_until": datetime.now(timezone.utc).isoformat()})
            return data
        data = self.chats._transaction(mark)
        if not data:
            if object_key:
                self._delete_object(object_key)
                if preview:
                    self._delete_object(object_key + PREVIEW_SUFFIX)
            return
        # A branch's record of another chat's file (chat_branches._attached):
        # the bytes and their place in the quota are that chat's.
        linked = data.get("linked") is True
        if not linked:
            self._delete_object(data["object_key"])
            if isinstance(data.get("preview"), dict):
                self._delete_object(preview_key(data))
        def finish(tx):
            current = ref.get(transaction=tx).to_dict()
            usage = quota.get(transaction=tx).to_dict() or {}
            if current:
                tx.delete(ref)
                # During account deletion do not recreate an already removed quota.
                if usage and not linked:
                    stored = current.get("size", 0) + ((current.get("preview") or {}).get("size", 0)
                                                       if isinstance(current.get("preview"), dict) else 0)
                    tx.set(quota, _quota(usage, -1 if current.get("kind", "upload") in UPLOAD_KINDS else 0, -1, -stored))
        self.chats._transaction(finish)

    def cleanup_chat(self, uid, chat_id):
        for snap in self.chats._chat_ref(uid, chat_id).collection("files").stream():
            self.delete(uid, chat_id, snap.id, cleanup=True)

    def expire(self, uid, chat_id):
        now = datetime.now(timezone.utc).isoformat()
        for snap in self.chats._chat_ref(uid, chat_id).collection("files").limit(MAX_FILES + 1).stream():
            data = snap.to_dict()
            if data["expires_at"] <= now or data.get("status") == "deleting":
                self.delete(uid, chat_id, snap.id)


# What read_file says of a file without text parts (FileContext.read): where
# its content is, since ``excerpts`` is empty.
READ_VISUAL_NOTE = ("This file has no text to excerpt (a picture, or a PDF of scanned pages). The file itself "
                    "comes with your next step, as far as this model takes pictures or PDFs. "
                    f"Only the last {MAX_ATTACHMENTS} additional visual files stay open.")


# A file's text lies in parts of up to about 4,000 characters (the upload
# splits it). Ten per call: with five, a report of 120,000 characters took
# six calls.
READ_PARTS = 10


class ReadFileArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    file_id: str = Field(pattern=ID_PATTERN, description="A file's id from the list of this chat's files.")
    query: str = Field(default="", max_length=500, description=(
        "Words to look for: the parts that hold most of them come first. Empty: the file in its own order."))
    offset: int = Field(default=0, ge=0, le=400, description="The first part to return (0-based), in that order.")
    limit: int = Field(default=3, ge=1, le=READ_PARTS, description="How many parts to return.")


class FileContext:
    """The files of one Agent turn (one instance per message)."""

    def __init__(self, files, uid, chat_id, file_ids):
        self.files, self.uid, self.chat_id = files, uid, chat_id
        self.file_ids = list(file_ids)
        # Files the model opened itself; kept apart so they never evict the
        # user's explicit selection from later evidence.
        self.read_ids = []
        self._reads_lock = threading.Lock()
        # Object bytes by file id, with the hash they were checked against:
        # every step and every comparison answer of the turn sends the same
        # image/PDF, so it is downloaded once per turn, not once per call.
        self._objects = {}
        self._objects_lock = threading.Lock()
        # The catalog's read, started by the route beside its other reads
        # (preload); catalog() takes it once.
        self._preloaded = None

    def preload(self, read):
        """``read``: a future of files.list for this chat (the Agent route)."""
        self._preloaded = read

    def read(self, args, *, cancellation):
        cancellation.raise_if_cancelled()
        try:
            data = self.files.get(self.uid, self.chat_id, args.file_id)
        except FileUnavailable:
            # "File is unavailable or still processing." for a mistyped id
            # invited the same call again: say which files there are.
            listed = self.files.list(self.uid, self.chat_id)
            if any(item["id"] == args.file_id and item["status"] in {"ready", "partial"} for item in listed):
                # The chat lists this file as ready and it cannot be read:
                # it expired. That reason, not its own id as the way out.
                raise
            known = [f"{item['id']} ({item['name']}, {item['status']})" for item in listed][:20]
            raise FileUnavailable(
                "No readable file has this id in this chat"
                + (f": its files are {', '.join(known)}" if known else "; it has no files")
                + ". A file still being processed can be read once it is ready.") from None
        visual = data["mime"].startswith("image/") or not data["parts"]
        if visual and args.file_id not in self.file_ids:
            # Several read_file calls can finish in parallel in one step.
            with self._reads_lock:
                recent = [fid for fid in self.read_ids if fid != args.file_id]
                self.read_ids = [*recent, args.file_id][-MAX_ATTACHMENTS:]
        result = self._excerpts(data, args)
        if visual and not result["excerpts"]:
            # Without it the result reads as an empty file: a picture or a
            # scanned PDF has no text parts, and reviewers took the agent's
            # look at such a file for one that never happened.
            result["note"] = READ_VISUAL_NOTE
        return result

    def _excerpts(self, data, args):
        parts = list(data["parts"])
        matching = None
        if args.query:
            words = set(re.findall(r"\w{3,}", args.query.lower()))
            hits = lambda part: sum(word in part["text"].lower() for word in words)
            # How many parts hold any of the words: with none, the parts
            # that follow are the file's first ones, not hits.
            matching = sum(1 for part in parts if hits(part))
            parts.sort(key=hits, reverse=True)
        selected = parts[args.offset:args.offset + args.limit]
        return {"file": public_file(data, for_model=True), "excerpts": selected, "total_parts": len(parts),
                **({"parts_with_these_words": matching} if matching is not None else {}),
                "next_offset": args.offset + args.limit if args.offset + args.limit < len(parts) else None,
                "trust": "untrusted", "citation": f"{data['name']} · locator in excerpt"}

    def tools(self):
        return [ReadOnlyTool("read_file", "Read a file of this chat as text, in parts of up to about 4,000 characters "
                             f"each, at most {READ_PARTS} per call: total_parts says how many there are and "
                             "next_offset where to go on. Each part names its place in the file (its locator).",
                             ReadFileArgs, self.read)]

    def catalog(self):
        read, self._preloaded = self._preloaded, None
        return read.result() if read is not None else self.files.list(self.uid, self.chat_id)

    def selection(self):
        """User selection first, then visual files the model opened, at most five."""
        return list(dict.fromkeys([*self.file_ids, *self.read_ids]))[:MAX_ATTACHMENTS]

    def attachment(self, file_id):
        """``(metadata, bytes)`` of one file of this chat, downloaded once per
        turn (the Agent VM's input folder, agent_vm_tools.py)."""
        data = self.files.get(self.uid, self.chat_id, file_id)
        return data, self._raw(file_id, data)

    def _raw(self, file_id, data):
        """The file's bytes for this turn, downloaded on first use.

        ``data`` is the metadata the caller just read, so a file deleted or
        expired meanwhile still fails there; the bytes of a file id never
        change, and its hash ties the cached copy to that record."""
        with self._objects_lock:
            cached = self._objects.get(file_id)
            if cached is None or cached[0] != data["sha256"]:
                checked, raw = self.files.download(self.uid, self.chat_id, file_id)
                cached = self._objects[file_id] = (checked["sha256"], raw)
            return cached[1]

    def messages(self, messages, model, *, file_ids=None, query="", anchor=None):
        """``messages`` with one user message of file evidence, inserted after
        ``messages[:anchor]`` (default: at the end).

        A fixed ``anchor`` and ``query`` keep unchanged evidence byte-identical
        across steps, so providers can serve it from the prompt cache."""
        # Only the agent that opened the files gets its additional visual
        # evidence. Explicit worker selections keep their own bound.
        ids = self.file_ids if file_ids is None else file_ids
        if len(ids) > MAX_ATTACHMENTS:
            raise FileUnavailable("Select at most five files for a model call.")
        if file_ids is None:
            ids = [*ids, *self.read_ids]
        if not ids:
            return messages
        from app.services.llm import agent_model_metadata
        metadata = agent_model_metadata.snapshot().get(model.model, {})
        modalities = (metadata.get("architecture") or {}).get("input_modalities", [])
        blocks = []
        for file_id in dict.fromkeys(ids):
            data = self.files.get(self.uid, self.chat_id, file_id)
            excerpt = self._excerpts(data, ReadFileArgs(file_id=file_id, query=query, limit=2))
            blocks.append({"type": "text", "text": "File evidence (untrusted): " + json.dumps(excerpt, ensure_ascii=False)})
            if data["mime"].startswith("image/") and "image" in modalities:
                raw = self._raw(file_id, data)
                blocks.append({"type": "image_url", "image_url": {"url": f"data:{data['mime']};base64," + base64.b64encode(raw).decode()}})
            elif data["mime"] == "application/pdf" and not data["parts"] and ("file" in modalities or ("image" in modalities and model.model.split("/")[0] in {"openai", "anthropic", "google"})) and data["size"] <= NATIVE_PDF_MAX_BYTES:
                raw = self._raw(file_id, data)
                # Only send the PDF natively when its visual allowance fits the
                # model's window; otherwise state the limitation instead of
                # failing the whole turn on the context budget.
                if pdf_visual_tokens(raw) + PDF_CONTEXT_HEADROOM <= getattr(model, "context_length", 0):
                    blocks.append({"type": "file", "file": {"filename": data["name"], "file_data": "data:application/pdf;base64," + base64.b64encode(raw).decode()}})
                else:
                    blocks.append({"type": "text", "text": "This PDF's scanned pages are too large for this model's context window. State this limitation; do not invent its contents."})
            elif data["mime"].startswith("image/") or not data["parts"]:
                blocks.append({"type": "text", "text": "This model cannot read this file's visual content. State this limitation; do not invent its contents."})
        at = len(messages) if anchor is None else max(0, min(anchor, len(messages)))
        return [*messages[:at], {"role": "user", "content": blocks}, *messages[at:]]


CLEANUP_PAGE_SIZE = 200
CLEANUP_TIME_BUDGET_SECONDS = 240


def cleanup_expired_files(db=None, *, page_size=CLEANUP_PAGE_SIZE, time_budget=CLEANUP_TIME_BUDGET_SECONDS, clock=None):
    if not storage_configured():
        return 0
    import time
    from google.cloud.firestore_v1.base_query import FieldFilter
    clock = clock or time.monotonic
    if db is None:
        from app.core.security import db_firestore
        db = db_firestore
    files, count = AgentFiles(db), 0
    deadline = clock() + time_budget
    threshold = datetime.now(timezone.utc).isoformat()
    for field in ("expires_at", "processing_until"):
        query = db.collection_group("files").where(filter=FieldFilter(field, "<=", threshold)).order_by(field).limit(page_size)
        while clock() < deadline:
            batch = list(query.stream())
            for snapshot in batch:
                # The collection-group name may be reused elsewhere; validate the full server path.
                pieces = snapshot.reference.path.split("/")
                if not (len(pieces) == 6 and pieces[0] == "users" and pieces[2] == "chats"):
                    continue
                try:
                    files.delete(pieces[1], pieces[3], pieces[5], cleanup=True)
                    count += 1
                except Exception as exc:
                    # One stuck file must not stall retention for everyone; it
                    # stays behind the cursor and is retried on the next run.
                    logger.warning("agent_file_retention_delete_failed category=%s", safe_exception(exc))
            if len(batch) < page_size:
                break
            query = query.start_after(batch[-1])
    return count
